# v2 speed/memory variant: pointwise Conv1d (kernel 1) left in fp32 by the exporter -> Transpose+MatMul(+Add)+Transpose,
# then int8 dynamic quantization of only those new MatMuls (same scheme as the model's other layers: per-tensor QInt8
# weights, DynamicQuantizeLinear activations). Speech model weights only; nothing here touches Gurbani text.
import sys, onnx, numpy as np
from onnx import helper, numpy_helper
from onnxruntime.quantization import quantize_dynamic, QuantType

src, mid, dst = sys.argv[1], sys.argv[2], sys.argv[3]
per_channel = len(sys.argv) > 4 and sys.argv[4] == 'pc'
m = onnx.load(src)
inits = {t.name: t for t in m.graph.initializer}
new_nodes, new_inits, mm_names, drop = [], [], [], set()
for n in m.graph.node:
    w = inits.get(n.input[1]) if n.op_type == 'Conv' and len(n.input) > 1 else None
    attrs = {a.name: helper.get_attribute_value(a) for a in n.attribute}
    if (w is not None and len(w.dims) == 3 and w.dims[2] == 1 and attrs.get('group', 1) == 1
            and 'pointwise' in w.name):
        W = numpy_helper.to_array(w)[:, :, 0]          # [Cout, Cin]
        base = n.name or n.output[0]
        wt = numpy_helper.from_array(np.ascontiguousarray(W.T), base + '_wT')  # [Cin, Cout]
        new_inits.append(wt); drop.add(w.name)
        t1, mmo = base + '_xT', base + '_mm'
        new_nodes.append(helper.make_node('Transpose', [n.input[0]], [t1], perm=[0, 2, 1], name=base + '_t1'))
        mmn = base + '_matmul'; mm_names.append(mmn)
        new_nodes.append(helper.make_node('MatMul', [t1, wt.name], [mmo], name=mmn))
        last = mmo
        if len(n.input) > 2 and n.input[2]:
            new_nodes.append(helper.make_node('Add', [mmo, n.input[2]], [base + '_ab'], name=base + '_add'))
            last = base + '_ab'
        new_nodes.append(helper.make_node('Transpose', [last], [n.output[0]], perm=[0, 2, 1], name=base + '_t2'))
    else:
        new_nodes.append(n)
del m.graph.node[:]; m.graph.node.extend(new_nodes)
keep = [t for t in m.graph.initializer if t.name not in drop]
del m.graph.initializer[:]; m.graph.initializer.extend(keep + new_inits)
print('pointwise convs rewritten:', len(mm_names))
onnx.save(m, mid)
quantize_dynamic(mid, dst, weight_type=QuantType.QInt8, per_channel=per_channel,
                 op_types_to_quantize=['MatMul'], nodes_to_quantize=mm_names)
print('saved', dst)
