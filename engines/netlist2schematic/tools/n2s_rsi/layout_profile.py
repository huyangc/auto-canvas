"""Editable starter for the controller. Export a copy, never import a proposed .py file."""

SOURCE = '''version = "R4.0-relational"

@layout(10, "block")
def integrity():
    interruption = mean(intrusion, coupled_out, gate_in)
    return mean(block, 100 - clip(45 * interruption))


@layout(12, "order")
def backbone():
    precedence = 100 - clip(100 * mean(uphill, tier_inversion))
    stacked = 100 - clip(12 * mean(through_offset, axis_error))
    return mean(order, precedence, stacked)


@layout(10, "axis")
def symmetry():
    common_source = 100 - clip(45 * hub_offset)
    shared_tail = 100 - clip(50 * tail)
    return mean(alignment, common_source, shared_tail)


@layout(10, "organization")
def neighborhood():
    return mean(organization, 100 - clip(12 * unrelated))


@layout(10, "access")
def attachments():
    direction = 100 - clip(85 * mean(reverse, wrong_side))
    paired = 100 - clip(24 * mean(lead, passive_tail, orbit))
    distance = 100 - clip(4 * contacts)
    return mean(direction, paired, distance, 100 - (100 - attachment) * 0.25)


@layout(8, "organization")
def input_to_output():
    return flow


@routing(15, "trace")
def tracking():
    return trace


@routing(8, "trace")
def supply_boundary():
    return 100 - clip(mean(25 * corridor, 25 * excess_h, 10 * outside_peak))


@routing(7, "trace")
def navigation():
    return 100 - clip(130 * crossings + 25 * first(crowded, 0) + 45 * turns + 5 * first(detour, 0))


@presentation(5, "label")
def annotation():
    return mean(label, 100 - clip(25 * name_rows))


@presentation(5, "organization")
def whitespace_balance():
    return mean(100 - clip(8 * (gap - 2.8)), 100 - clip(12 * (balance - 0.15)))
'''
