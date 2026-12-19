"""Evaluated production defaults with independent per-strategy rollback.

Names retain their RSI prefix for backwards-compatible per-strategy opt-outs.
Historical experiment drivers explicitly turn defaults off before selecting
their frozen configuration. Production callers do not need an environment flag.
"""
import os
from types import MappingProxyType

DEFAULTS_FLAG = 'NETLIST2SCHEMATIC_RSI_DEFAULTS'
RETAINED = MappingProxyType({
    'NETLIST2SCHEMATIC_RSI_RECOVERY': 'keep-normal-success',
    'NETLIST2SCHEMATIC_RSI_POWER': 'directional',
    'NETLIST2SCHEMATIC_RSI_BRIDGE': 'two-ended',
    'NETLIST2SCHEMATIC_RSI_PARTIAL': 'known-modules',
    'NETLIST2SCHEMATIC_RSI_INLINE': 'capacitive-taps',
    'NETLIST2SCHEMATIC_RSI_DEFERRED': 'flexible-core',
    'NETLIST2SCHEMATIC_RSI_ISLANDS': 'separate',
    'NETLIST2SCHEMATIC_RSI_PURE': 'source-nodes',
    'NETLIST2SCHEMATIC_RSI_MODULE_ACCESS': 'prefilter',
    'NETLIST2SCHEMATIC_RSI_JOINT_ACCESS': 'host-local',
    'NETLIST2SCHEMATIC_RSI_NETWORK_ROWS': 'single-feed',
    'NETLIST2SCHEMATIC_RSI_BAY_CHANNEL': 'reserve',
    # Same finite-coordinate L-infinity distances. Final checks remain independent.
    'NETLIST2SCHEMATIC_RSI_CLEARANCE': 'direct',
    # 'dense' limits the acceleration to sampled routing graphs. Timing can
    # affect the winning route even though the geometry checks are identical.
    'NETLIST2SCHEMATIC_RSI_SEARCH_INDEX': 'local',
    'NETLIST2SCHEMATIC_RSI_TRACK_SAMPLING': 'adaptive',
    'NETLIST2SCHEMATIC_RSI_MODULE_SLOTS': 'access',
    'NETLIST2SCHEMATIC_RSI_SUPPLY_ROWS': 'channel',
    'NETLIST2SCHEMATIC_RSI_LABEL_INDEX': 'local',
    'NETLIST2SCHEMATIC_RSI_LABEL_PAIR': 'boundary',
    'NETLIST2SCHEMATIC_RSI_LABEL_SLOTS': 'boundary',
    # Round five: exact-image engineer review plus the frozen 100-case run.
    # Unknown aesthetic metrics remain unknown; see layout-round5-results.md.
    'NETLIST2SCHEMATIC_RSI_PORT_SHAPES': 'port-led',
    'NETLIST2SCHEMATIC_RSI_FORK_DOMAINS': 'port-intervals',
    'NETLIST2SCHEMATIC_RSI_DISPLAY_DOMAINS': 'coordinate',
    'NETLIST2SCHEMATIC_RSI_REGION_ORDER': 'off',
    'NETLIST2SCHEMATIC_RSI_BRIDGE_ACCESS': 'off',
    # Bounded bridge-axis reservation: frozen 100-case regression and exact
    # engineer-reviewed outputs. The broader shape-search prototype stays off.
    # See coupled-optimization-results.md for unknown metrics and limitations.
    'NETLIST2SCHEMATIC_RSI_BRIDGE_RESERVATION': 'bounded-span',
    'NETLIST2SCHEMATIC_RSI_PRESENTATION_ELIGIBILITY': 'verify',
    # Both primary candidates refine eligible inputs and their dedicated tails.
    'NETLIST2SCHEMATIC_RSI_LOCAL_AXIS': 'centered',
    # Prefer a proven common approach, then compare the two finished routes.
    'NETLIST2SCHEMATIC_RSI_ROUTE_CHOICE': 'sparse',
    'NETLIST2SCHEMATIC_RSI_BRANCH_TAP': 'shared',
    # Reserve signal access while planning and growing trees. The previous
    # winner-only reroute remains available for explicit baseline replays.
    'NETLIST2SCHEMATIC_RSI_COMMON_RAILS': 'project',
    'NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR': 'off',
    'NETLIST2SCHEMATIC_RSI_PORT_SPAN': 'nearby',
    'NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING': 'channels',
})


def strategy_mode(flag):
    """Explicit overrides win; unknown/unsupported modes never imply enablement."""
    default = RETAINED[flag] if os.environ.get(DEFAULTS_FLAG, 'on') == 'on' else 'off'
    return os.environ.get(flag, default)
