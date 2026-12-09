"""Opt-in projection of verified modules when another island is unresolved."""
from copy import deepcopy
from netlist2schematic.common.retained_strategies import strategy_mode


def preserve_known_modules(plan, comps):
    """Unresolved guests stay in the ordinary core; no port is contracted.

    Coverage retains its original denominator. This changes the placement
    partition only, and never claims to recognize the unresolved island.
    """
    if strategy_mode('NETLIST2SCHEMATIC_RSI_PARTIAL') != 'known-modules':
        return plan
    if (plan['applicable'] or not 0 < plan['covered_count'] < plan['guest_count']
            or not any(c['symbol'] in ('nmos','pmos','npn','pnp') for c in comps)):
        return plan
    # A completely unanchored island is not made placeable by this fallback.
    if (any(g['role']=='unanchored' for g in plan['groups'])
            or any(not island.get('ports') for island in plan.get('skipped', ()))):
        return plan
    embedded={n for group in plan['groups'] for n in group['members']}
    deferred=set(plan['guest_ids'])-embedded
    result=deepcopy(plan)
    result.update(applicable=True,embedded_guest_ids=sorted(embedded),
        core_ids=[c['id'] for c in comps if c['id'] not in embedded],
        partial_modules=dict(version='known-modules-mixed-core-v1',
            embedded=sorted(embedded),deferred=sorted(deferred),
            evidence='verified_two_terminal_modules_retained_unresolved_island_uses_original_core',
            coverage_count=plan['covered_count'],coverage_total=plan['guest_count']))
    return result
