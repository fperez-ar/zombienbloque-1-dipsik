#!/usr/bin/env python3
"""Print the union bounds of every vertex primitive in a GLB."""
import json
import struct
import sys


def main(paths):
    for path in paths:
        d = open(path, 'rb').read()
        n = struct.unpack('<I', d[12:16])[0]
        j = json.loads(d[20:20 + n])
        acc = [a for a in j['accessors'] if a.get('type') == 'VEC3' and 'min' in a]
        if not acc:
            print(path, 'no position accessors')
            continue
        mn = [min(a['min'][i] for a in acc) for i in range(3)]
        mx = [max(a['max'][i] for a in acc) for i in range(3)]
        print(f"{path}: min=({mn[0]:.3f}, {mn[1]:.3f}, {mn[2]:.3f}) "
              f"max=({mx[0]:.3f}, {mx[1]:.3f}, {mx[2]:.3f})")


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('usage: verify_glb.py <file.glb> [more.glb ...]')
    main(sys.argv[1:])
