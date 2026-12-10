"""Describe pose changes for review triage, not a readability score.

Ignore whole-drawing translation/reflection when counting reorganized devices.
Physical axes, pin-alignment dx and freely inserted module offsets all matter.
The descriptor never declares a change beneficial or substitutes for standard.
"""
from statistics import median

from rsi_layout_inventory import _center

def describe(before, after):
    if set(before['placement']) != set(after['placement']):
        return dict(state='unknown', reason='different_device_inventory')
    names = sorted(before['placement'])
    if not names:
        return dict(state='unknown', reason='empty_placement')
    a = {n: _center(before, n) for n in names}
    b = {n: _center(after, n) for n in names}
    trials = []
    for reflect in (1, -1):
        shift = (median(a[n][0]-reflect*b[n][0] for n in names),
                 median(a[n][1]-b[n][1] for n in names))
        delta = {n: (reflect*b[n][0]+shift[0]-a[n][0], b[n][1]+shift[1]-a[n][1]) for n in names}
        trials.append((sum(abs(x)+abs(y) for x,y in delta.values()), reflect == -1, shift, delta))
    _, reflected, shift, deltas = min(trials, key=lambda r: (r[0], r[1]))
    moved = {n: list(delta) for n,delta in deltas.items() if max(map(abs,delta)) > 1e-6}
    return dict(state='described', reflected=reflected, translation=list(shift),
                relative_position_changes=moved, changed_count=len(moved),
                maximum_displacement=max((max(map(abs,d)) for d in moved.values()), default=0.),
                evidence='native_physical_centers', material_layout_improvement=None,
                reason='Review descriptor only; motion magnitude is not aesthetic benefit')
