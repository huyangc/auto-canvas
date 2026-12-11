"""Choose a bridge's initial longitudinal axis from its real host exits.

This is a display-space decision, not conduction inference. Logical active
rows, roles, pin geometry and fixed positions keep their original contracts.
"""
from ...common.retained_strategies import strategy_mode

FLAG = 'NETLIST2SCHEMATIC_RSI_BRIDGE_RESERVATION'
VERSION = 'bridge-port-span-axis-v12'


def enabled():
    return strategy_mode(FLAG) in ('port-span', 'fitting-span', 'bounded-span')


def direction(par, frame, index, group, first, second, options, original, *, deadline=None):
    mode = strategy_mode(FLAG)
    if not enabled() or group['role'] != 'bridge' or group.get('_bridge_keep_original_axis'):
        return original
    from .placement import _point_exit
    a, b = (_point_exit(par, frame, index, t, options) for t in (first, second))
    delta = (b[0]-a[0], b[1]-a[1])
    # Equal spans keep the old path. Shared supply or transistor type never
    # defines the direction, and inline/terminal roles never enter this rule.
    if abs(delta[1]) > abs(delta[0]) + options.grid_step:
        proposed = (0, 1 if delta[1] > 0 else -1)
        if mode in ('fitting-span', 'bounded-span'):
            from .module_geometry import template
            geometry = template(par, frame, frame.comps, index, group['module'], proposed, options,
                spacing=group.get('spacing_policy','compact'), extra_keepout=group.get('extra_keepout',0),
                deadline=deadline)
            allowance = 2*options.cross_clearance if mode == 'bounded-span' else 0
            if geometry is None or abs(delta[1])+allowance < geometry['extent']+2*options.cross_clearance:
                return original
            missing = geometry['extent']+2*options.cross_clearance-abs(delta[1])
            if missing > 1e-8:
                # The ordinary reservation shifts a suffix of the shared row
                # axis. A fixed device anywhere in that suffix blocks it;
                # retain the previously usable horizontal proposal in that
                # case, without moving or temporarily unfixing anything.
                rows = [frame.cell_of[index[t[0]]][0] for t in (first, second)]
                fixed = getattr(frame, 'fixed', ())
                fixed_cells = getattr(frame, 'fixed_cells', {})
                boundary = max(rows)
                if rows[0] == rows[1] or any(
                        frame.cell_of[i][0] >= boundary
                        for i, comp in enumerate(frame.comps)
                        if i in fixed or comp['id'] in fixed or i in fixed_cells):
                    return original
        return proposed
    return original
