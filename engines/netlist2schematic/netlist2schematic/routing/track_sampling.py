"""Try a subset of real tracks first when the two-heading graph is dense.

The grid is a search space, not geometry. An edge spanning omitted coordinates
still goes through Scene.edge_check over its entire length. Original coordinates
remain available for narrow gaps and small tree-attachment windows.
"""
FLAG = 'NETLIST2SCHEMATIC_RSI_TRACK_SAMPLING'
MODE = 'adaptive'


def thin_axes(axes, start, tree, extra_points, pitch):
    protected = {tuple(start), *(tuple(point) for point in extra_points)}
    protected.update(tuple(point) for segment in tree for point in segment)
    result = []
    for k, axis in enumerate(axes):
        keep = {point[k] for point in protected}
        chosen = []
        for value in axis:
            if not chosen or value - chosen[-1] >= pitch or value in keep:
                chosen.append(value)
        result.append(chosen)
    return result


def policy(scene, axes):
    """Require both search pressure and redundant tracks, regardless of device count."""
    options = scene.options
    size = len(axes[0]) * len(axes[1])
    # Two possible incoming headings. Don't sample small graphs or circumvent
    # a user-specified small graph/state cap.
    # A later tree may grow the axes up to max_nodes. A tight custom cap
    # should go entirely to the original grid, never to a speculative pass.
    if options.max_expansions < 2 * options.max_nodes:
        return None
    if size > options.max_nodes or 2*size < max(65_536, options.max_expansions/3):
        return None
    pitch = max(options.cross_clearance, options.center_spacing, options.grid_step)
    reduced = thin_axes(axes, (axes[0][0], axes[1][0]), (), (), pitch)
    if len(reduced[0])*len(reduced[1]) > size/2:
        return None
    return dict(version='adaptive-tracks-v1', pitch=pitch, original_nodes=size,
                searches=0, dense_retries=0, dense_recoveries=0, broad_misses=0)
