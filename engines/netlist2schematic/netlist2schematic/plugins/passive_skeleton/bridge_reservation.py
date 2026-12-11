"""Choose a bridge's initial longitudinal axis from its real host exits.

This is a display-space decision, not conduction inference. Logical active
rows, roles, pin geometry and fixed positions keep their original contracts.
"""
from ...common.retained_strategies import strategy_mode

FLAG = 'NETLIST2SCHEMATIC_RSI_BRIDGE_RESERVATION'
VERSION = 'bridge-port-span-axis-v1'


def direction(par, frame, index, group, first, second, options, original):
    if strategy_mode(FLAG) != 'port-span' or group['role'] != 'bridge':
        return original
    from .placement import _point_exit
    a, b = (_point_exit(par, frame, index, t, options) for t in (first, second))
    delta = (b[0]-a[0], b[1]-a[1])
    # Equal spans keep the old path. Shared supply or transistor type never
    # defines the direction, and inline/terminal roles never enter this rule.
    if abs(delta[1]) > abs(delta[0]) + options.grid_step:
        return (0, 1 if delta[1] > 0 else -1)
    return original
