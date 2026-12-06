#!/usr/bin/env python3
"""Report z-fighting risk in building GLBs: coplanar and near-parallel faces.

Only same-direction coplanar faces fight (both surfaces visible from the same
side). Opposite-direction coplanar faces are touching solids and are occluded,
so they are skipped. Coordinate system is Blender Z-up (the game's up axis).

The Z=0 base plane is skipped by default: every part sits on it and the terrain
hides it. Areas are summed per triangle pair, so a quad covered by another quad
reports twice its true overlap - read them as a magnitude, not an exact surface.

exit status: 0 = clean, 1 = findings. Findings are ranked by overlap area; up to
you to judge which ones are enclosed by other geometry (see skill doc).
"""
import argparse
import json
import struct
import sys
from collections import defaultdict

import numpy as np

CT = {5120: ('b', 1), 5121: ('B', 1), 5122: ('h', 2), 5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def load(path):
    d = open(path, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    off = 20 + jl
    bl = struct.unpack('<I', d[off:off + 4])[0]
    return json.loads(d[20:off]), d[off + 8:off + 8 + bl]


def accessor(j, buf, i):
    a = j['accessors'][i]
    bv = j['bufferViews'][a['bufferView']]
    fmt, size = CT[a['componentType']]
    n = NC[a['type']]
    base = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = bv.get('byteStride') or size * n
    out = np.empty((a['count'], n))
    for k in range(a['count']):
        out[k] = struct.unpack_from('<' + fmt * n, buf, base + k * stride)
    return out


def node_matrix(node):
    if 'matrix' in node:
        return np.array(node['matrix']).reshape(4, 4).T
    m = np.eye(4)
    if 'rotation' in node:
        x, y, z, w = node['rotation']
        m[:3, :3] = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    if 'scale' in node:
        m[:3, :3] = m[:3, :3] @ np.diag(node['scale'])
    if 'translation' in node:
        m[:3, 3] = node['translation']
    return m


def triangles(path):
    j, buf = load(path)
    mats = [m.get('name', 'mat%d' % i) for i, m in enumerate(j.get('materials', []))]
    out = []

    def walk(ni, parent):
        node = j['nodes'][ni]
        m = parent @ node_matrix(node)
        if 'mesh' in node:
            for p in j['meshes'][node['mesh']]['primitives']:
                pos = accessor(j, buf, p['attributes']['POSITION'])
                idx = accessor(j, buf, p['indices']).astype(int) if 'indices' in p \
                    else np.arange(len(pos))
                v = (np.c_[pos, np.ones(len(pos))] @ m.T)[:, :3]
                v = np.c_[v[:, 0], -v[:, 2], v[:, 1]]  # glTF Y-up -> Blender Z-up
                mat = mats[p['material']] if 'material' in p else '?'
                for t in idx.reshape(-1, 3):
                    out.append((v[t], mat))
        for c in node.get('children', []):
            walk(c, m)

    for ni in j['scenes'][j.get('scene', 0)]['nodes']:
        walk(ni, np.eye(4))
    return out


def area(poly):
    if len(poly) < 3:
        return 0.0
    s = sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1]
            for i in range(len(poly)))
    return abs(s) / 2


def ccw(poly):
    s = sum(poly[i][0] * poly[(i + 1) % len(poly)][1] - poly[(i + 1) % len(poly)][0] * poly[i][1]
            for i in range(len(poly)))
    return poly if s > 0 else poly[::-1]


def clip(poly, p0, p1):
    """Sutherland-Hodgman, keep the side left of p0 -> p1."""
    out = []
    for i in range(len(poly)):
        cur, nxt = poly[i], poly[(i + 1) % len(poly)]
        sc = (p1[0] - p0[0]) * (cur[1] - p0[1]) - (p1[1] - p0[1]) * (cur[0] - p0[0])
        sn = (p1[0] - p0[0]) * (nxt[1] - p0[1]) - (p1[1] - p0[1]) * (nxt[0] - p0[0])
        if sc >= 0:
            out.append(cur)
        if (sc > 0 > sn) or (sc < 0 < sn):
            t = sc / (sc - sn)
            out.append((cur[0] + t * (nxt[0] - cur[0]), cur[1] + t * (nxt[1] - cur[1])))
    return out


def overlap(P, Q):
    """Clipped overlap area of two coplanar convex polygons given as 2D points."""
    res = ccw(list(P))
    Q = ccw(list(Q))
    for i in range(len(Q)):
        res = clip(res, Q[i], Q[(i + 1) % len(Q)])
        if len(res) < 3:
            return 0.0
    return area(res)


def faces_of(path):
    """Axis-aligned faces as dicts: axis, sign, plane, 2D polygon, material."""
    out = []
    for v, mat in triangles(path):
        n = np.cross(v[1] - v[0], v[2] - v[0])
        ln = np.linalg.norm(n)
        if ln < 1e-12:
            continue
        n /= ln
        ax = int(np.argmax(np.abs(n)))
        if abs(n[ax]) < 0.999:
            continue  # slanted face (roof prism) - not analysed
        u, w = [k for k in range(3) if k != ax]
        out.append(dict(ax=ax, sg=1 if n[ax] > 0 else -1, pl=round(v[0][ax], 4),
                        poly=[(v[k][u], v[k][w]) for k in range(3)], mat=mat))
    return out


def check(path, near, min_area, ground):
    fs = faces_of(path)
    hits = defaultdict(lambda: [0.0, 0])
    groups = defaultdict(list)
    for f in fs:
        groups[(f['ax'], f['sg'], f['pl'])].append(f)
    for (ax, sg, pl), co in groups.items():
        if not ground and ax == 2 and abs(pl) < 1e-6:
            continue
        for i in range(len(co)):
            for k in range(i + 1, len(co)):
                if co[i]['mat'] == co[k]['mat']:
                    continue
                a = overlap(co[i]['poly'], co[k]['poly'])
                if a > min_area:
                    key = ('COPLANAR', ax, pl) + tuple(sorted((co[i]['mat'], co[k]['mat'])))
                    hits[key][0] += a
                    hits[key][1] += 1
    for ax in range(3):
        for sg in (1, -1):
            pls = sorted({f['pl'] for f in fs if f['ax'] == ax and f['sg'] == sg})
            for lo, hi in zip(pls, pls[1:]):
                d = hi - lo
                if not 0 < d <= near:
                    continue
                for f in groups[(ax, sg, lo)]:
                    for g in groups[(ax, sg, hi)]:
                        if f['mat'] == g['mat']:
                            continue
                        a = overlap(f['poly'], g['poly'])
                        if a > min_area:
                            key = ('gap %.4f' % d, ax, lo) + tuple(sorted((f['mat'], g['mat'])))
                            hits[key][0] += a
                            hits[key][1] += 1
    rows = sorted(((v[0], v[1], k) for k, v in hits.items()), reverse=True)
    print('%s: %d faces, %d findings' % (path, len(fs), len(rows)))
    for a, n, (kind, ax, pl, m1, m2) in rows:
        print('  %-11s %s=%+.4f  %s / %s  area=%.4f n=%d'
              % (kind, 'XYZ'[ax], pl, m1, m2, a, n))
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('files', nargs='+')
    ap.add_argument('-n', '--near', type=float, default=0.006,
                    help='report same-direction faces closer than this (default 0.006)')
    ap.add_argument('-a', '--min-area', type=float, default=0.0015,
                    help='min overlap area to report (default 0.0015)')
    ap.add_argument('-g', '--include-ground', action='store_true',
                    help='also report coplanar faces on the Z=0 base plane')
    args = ap.parse_args()
    dirty = False
    for p in args.files:
        dirty |= bool(check(p, args.near, args.min_area, args.include_ground))
    return 1 if dirty else 0


if __name__ == '__main__':
    sys.exit(main())
