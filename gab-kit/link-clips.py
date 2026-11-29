#!/usr/bin/env python3
"""gab-kit/link-clips.py [dataset dir] [clips dir]
The GAB tools read each recording by its original file name from one clips folder (VF_CLIPS, default
~/personal/live-darbar-venues/clips). This links every <dataset>/<content_folder>/<id>/audio.wav of the Hugging Face
dataset to <clips>/<source_file> (manifest.csv column). Nothing is copied or changed in the dataset."""
import csv, os, sys
ds = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else os.environ.get('VF_BENCHMARK', '~/personal/vf-benchmark'))
clips = os.path.expanduser(sys.argv[2] if len(sys.argv) > 2 else os.environ.get('VF_CLIPS', '~/personal/live-darbar-venues/clips'))
os.makedirs(clips, exist_ok=True)
made = had = no_audio = 0
for r in csv.DictReader(open(os.path.join(ds, 'manifest.csv'), newline='')):
    src = os.path.join(ds, r['content_folder'], r['id'], 'audio.wav')
    name = os.path.basename(r.get('source_file') or '')
    if not name or not os.path.exists(src):
        no_audio += 1
        continue
    dst = os.path.join(clips, name)
    if os.path.lexists(dst):
        had += 1
        continue
    os.symlink(src, dst)
    made += 1
print(f'{made} linked, {had} already there, {no_audio} rows without audio in the dataset; clips folder: {clips}')
