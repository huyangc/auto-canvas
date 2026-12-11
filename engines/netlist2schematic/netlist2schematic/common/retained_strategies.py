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
    'NETLIST2SCHEMATIC_RSI_CLEARANCE': 'off',
    'NETLIST2SCHEMATIC_RSI_LABEL_SLOTS': 'boundary',
    # Round five: exact-image engineer review plus the frozen 100-case run.
    # Unknown aesthetic metrics remain unknown; see layout-round5-results.md.
    'NETLIST2SCHEMATIC_RSI_PORT_SHAPES': 'port-led',
    'NETLIST2SCHEMATIC_RSI_FORK_DOMAINS': 'port-intervals',
    'NETLIST2SCHEMATIC_RSI_DISPLAY_DOMAINS': 'coordinate',
    'NETLIST2SCHEMATIC_RSI_REGION_ORDER': 'off',
    'NETLIST2SCHEMATIC_RSI_PRESENTATION_ELIGIBILITY': 'verify',
    # Corpus-derived coupling is experimental until routed regression/review.
    'NETLIST2SCHEMATIC_RSI_COUPLED_MODULES': 'off',
})


def strategy_mode(flag):
    """Explicit overrides win; unknown/unsupported modes never imply enablement."""
    default = RETAINED[flag] if os.environ.get(DEFAULTS_FLAG, 'on') == 'on' else 'off'
    return os.environ.get(flag, default)
