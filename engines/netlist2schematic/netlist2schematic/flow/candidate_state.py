"""Serialize an already routed candidate without searching or publishing it."""
from copy import deepcopy
from hashlib import sha256

from netlist2schematic.common.sa_common import saved_resource_root


def snapshot(result, source, cell, par, seed, identifier, stage, *,
             source_hash, resource=None, supply_policy=None):
    from netlist2schematic.flow.run_flow import _saved_positions
    from netlist2schematic.routing.directional_power import experimental_connections
    from netlist2schematic.routing.routing_rules import RoutingOptions

    placement, comps, nets, index, metadata, routed = result
    if routed[2].get('valid') is not True:
        raise ValueError('Cannot serialize unverified wires as a successful candidate')
    if sha256(source.read_bytes()).hexdigest() != source_hash:
        raise ValueError('Source changed before candidate snapshot')
    data = deepcopy(metadata)
    data.pop('_candidate_cleanup', None)
    data.update(format_version=1, source_netlist=str(source), source_cell=cell,
        source_sha256=source_hash, analog_canvas_root=resource or saved_resource_root(), mode='layered',
        seed=seed, supply_marker_policy=supply_policy,
        placement=_saved_positions(placement, comps), routes=dict(deepcopy(routed[0])),
        metrics=deepcopy(routed[1]), validation=deepcopy(routed[2]),
        candidate_archive=dict(candidate_id=identifier, stage=stage,
            independent_export_validation='pending', no_layout_or_route_replay=True))
    if hasattr(placement, 'column_x') and hasattr(placement, 'row_y'):
        data['layout_grid'] = dict(column_x=list(placement.column_x), row_y=list(placement.row_y))
    connections = getattr(placement, 'power_connections', None)
    if connections is not None:
        data['power_connections'] = deepcopy(connections)
    elif 'power_connections' not in data:
        connections = experimental_connections(par, nets, placement, index,
            RoutingOptions(**routed[2].get('parameters', {})))
        if connections is not None:
            data['power_connections'] = connections
            data['directional_power'] = dict(version='opposed-supply-exit-v1',
                reason='legacy_supply_lead_opposes_real_pin', symbol_geometry_unchanged=True)
    return data
