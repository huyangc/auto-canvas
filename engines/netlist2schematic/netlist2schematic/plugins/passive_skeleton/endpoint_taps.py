"""Display-only evidence for unique R/L continuations with capacitive taps."""
from copy import deepcopy
from netlist2schematic.common.retained_strategies import strategy_mode


def capacitive_endpoint_bridges(devices, comps, groups, established):
    """Ignore capacitive endpoint taps only while checking an existing module.

    No internal branch, extra channel host, rail-to-device attachment, or
    parallel module gains a new ordering rule. The original ports/anchors
    still drive packing, routing and independent validation.
    """
    if strategy_mode('NETLIST2SCHEMATIC_RSI_INLINE')!='capacitive-taps':
        return [],[]
    from .plan import _conduction_bridges
    from netlist2schematic.plugins.layout_shared.branch_levels import _conduction_orders, _visible_incidence, _rail
    incidence=_visible_incidence(comps)
    eligible={frozenset(g['members']) for g in groups
        if g['module']['kind']!='parallel' and all(devices[n]['cls']=='PASSIVE'
            and devices[n]['type'] in ('R','L') for n in g['members'])}
    known={frozenset(b['members']) for b in established}
    if not eligible-known:return [],[]
    projected=[dict(c,nodes={} if devices[c['id']]['cls']=='PASSIVE'
        and devices[c['id']]['type']=='C' else c['nodes']) for c in comps]
    possible,_=_conduction_bridges(devices,projected)
    candidates=[];skipped=[]
    for bridge in possible:
        members=frozenset(bridge['members'])
        if members not in eligible or members in known:continue
        hosts={};taps={};invalid=False
        for net in bridge['path'][1:-1]:
            if any(n not in members for n,p in incidence[net]):invalid=True
        for net in (bridge['start'],bridge['end']):
            if _rail(net):invalid=True;break
            channels=[];caps=[]
            for name,pin in incidence[net]:
                if name in members:continue
                device=devices[name]
                if device['cls']=='PASSIVE' and device['type']=='C':
                    caps.append([name,pin]);continue
                if device['cls'] in ('MOS','BJT'):
                    if pin in (('D','S') if device['cls']=='MOS' else ('C','E')):
                        channels.append([name,pin])
                    elif pin not in ('G','B'):invalid=True
                else:invalid=True
            if len(channels)!=1:invalid=True
            else:hosts[net]=channels[0]
            taps[net]=caps
        if invalid or not any(taps.values()) or len({p[0] for p in hosts.values()})!=2:
            continue
        candidates.append(dict(deepcopy(bridge),conduction_ports=hosts,capacitive_taps=taps,
            display_evidence='unique_rl_hosts_with_capacitive_endpoint_taps'))
    # New evidence must not delete any established ordering when a cycle occurs.
    _,accepted,rejected,_=_conduction_orders(devices,[*established,*candidates])
    wanted={frozenset(b['members']) for b in candidates}
    return ([b for b in accepted if frozenset(b['members']) in wanted],
            [b for b in rejected if frozenset(b['members']) in wanted])
