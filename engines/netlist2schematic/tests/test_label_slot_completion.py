"""Complete a missed near-owner pocket without weakening the display contract."""
import unittest
from unittest.mock import patch

from netlist2schematic.rendering import nearby_labels as labels
from netlist2schematic.rendering.sa_render import _overlap


def bounds(x, y, text, align, kind):
    width = 10
    left = x - (width if align == 'end' else width/2 if align == 'middle' else 0)
    return left, y, left+width, y+6


def fixture(dx=0, dy=0, mirror=False):
    def box(b):
        x0, y0, x1, y1 = b
        if mirror:x0, x1 = -x1, -x0
        return x0+dx, y0+dy, x1+dx, y1+dy
    own = box((0, 0, 20, 20))
    # A real empty pocket exists above the owner, between nearby drawing
    # obstacles. The ordinary six-gap templates miss its narrow y interval.
    obstacles = [box(b) for b in [(-100,-100,1,100),(19,-100,100,100),
                                 (1,-100,19,-14),(-100,22,100,100)]]
    record = dict(kind='component', text='Q7', component='device', owner_box=own,
                  anchor=((own[0]+own[2])/2,(own[1]+own[3])/2),candidates=[])
    return record, [own,*obstacles]


def assign(record, boxes, *, mode='boundary', wires=(), **kwargs):
    return labels.assign([record], {record['component']:record['owner_box']},
        boxes,wires,bounds,lambda _: (),font_size=15,slot_completion=mode,**kwargs)


class LabelSlotCompletionTests(unittest.TestCase):
    def test_legal_pocket_is_found_with_the_original_distance_and_collision_rules(self):
        record, boxes = fixture()
        with self.assertRaisesRegex(ValueError,'nearby readable'):
            assign(record,boxes,mode='off')
        choices,report = assign(record,boxes)
        b=choices[0][4]
        self.assertLessEqual(labels.box_distance(b,record['owner_box']),37.5)
        self.assertFalse(any(_overlap(b,o,2) for o in boxes))
        self.assertLessEqual(report['slot_completion']['attempts'],1024)
        self.assertTrue(report['slot_completion']['policy_unchanged'])

    def test_translated_mirrored_and_renamed_pockets_remain_legal(self):
        for dx,dy,mirror in [(0,0,False),(137,-63,False),(137,-63,True)]:
            record,boxes=fixture(dx,dy,mirror)
            record.update(text='R8',component='renamed')
            choices,_=assign(record,boxes)
            self.assertFalse(any(_overlap(choices[0][4],o,2) for o in boxes))
            self.assertEqual(choices,assign(record,boxes)[0])

    def test_existing_success_does_not_call_completion_or_change_records(self):
        record, _ = fixture()
        boxes=[record['owner_box']]
        reference=assign(record,boxes,mode='off')
        with patch.object(labels,'boundary_candidates',side_effect=AssertionError('No extra search')):
            self.assertEqual(reference,assign(record,boxes))
        self.assertNotIn('slot_completion',reference[1])

    def test_real_blockage_still_fails_and_never_detaches_the_label(self):
        record, boxes=fixture()
        boxes.append((-200,-200,200,200))
        with self.assertRaisesRegex(ValueError,'nearby readable'):
            assign(record,boxes)

    def test_wire_in_the_only_pocket_is_not_ignored(self):
        record,boxes=fixture()
        wire=((-100,-7),(100,-7))
        with self.assertRaisesRegex(ValueError,'nearby readable'):
            assign(record,boxes,wires=[wire])

    def test_does_not_claim_a_neighbors_pocket(self):
        record,boxes=fixture()
        neighbor=(3,-16,17,-13)
        choices,_=labels.assign([record],{'device':record['owner_box'],'closer':neighbor},
            boxes,(),bounds,lambda _: (),font_size=15,slot_completion='boundary')
        self.assertLessEqual(labels.box_distance(choices[0][4],record['owner_box']),
                             labels.box_distance(choices[0][4],neighbor)+1e-8)

    def test_expired_shared_deadline_does_not_start_completion(self):
        record,boxes=fixture()
        with patch.object(labels,'perf_counter',side_effect=[0.,2.]), \
             patch.object(labels,'boundary_candidates',side_effect=AssertionError('No time remains')):
            with self.assertRaisesRegex(ValueError,'nearby readable'):
                assign(record,boxes,seconds=1)

    def test_completion_does_not_bypass_the_joint_assignment_state_limit(self):
        record,boxes=fixture()
        with self.assertRaisesRegex(ValueError,'finite search'):
            assign(record,boxes,max_states=0)

    def test_boundary_collection_stops_without_materializing_all_wires(self):
        record,_=fixture()
        consumed=[]
        def wires():
            for i in range(10000):
                consumed.append(i)
                yield ((i,70),(i+1,70))
        with patch.object(labels,'perf_counter',side_effect=lambda: 2. if len(consumed)>=3 else 0.):
            candidates=list(labels.boundary_candidates(record,[],wires(),bounds,15,deadline=1.))
        self.assertEqual([],candidates)
        self.assertEqual(3,len(consumed))

    def test_expired_boundary_search_does_not_read_obstacles(self):
        record,_=fixture()
        def forbidden():
            raise AssertionError('Expired search must not read geometry')
            yield
        with patch.object(labels,'perf_counter',return_value=2.):
            self.assertEqual([],list(labels.boundary_candidates(
                record,forbidden(),forbidden(),bounds,15,deadline=1.)))

    def test_joint_dead_end_recovers_only_if_both_labels_can_stay_nearby(self):
        # A shared pocket is equidistant to the two owners. Both ordinary
        # pools are nonempty but the same rectangle cannot host both labels.
        owners = {'left': (0,0,20,20), 'right': (40,0,60,20)}
        records = [dict(kind='component', component=k, text=k, owner_box=b,
                        anchor=(b[0]+10,10), candidates=[(25,7,'start')])
                   for k,b in owners.items()]

        def draw(mode, states=20000, obstacles=()):
            boxes = list(owners.values()) + list(obstacles)
            with patch.object(labels,'local_candidates',return_value=[]):
                return labels.assign(records, owners, boxes, (), bounds, lambda _: (),
                                     font_size=15, slot_completion=mode, max_states=states)

        with self.assertRaisesRegex(ValueError,'finite search'):
            draw('off')
        with self.assertRaisesRegex(ValueError,'finite search'):
            draw('joint-boundary', states=2)
        with self.assertRaisesRegex(ValueError,'finite search'):
            draw('joint-boundary', obstacles=[(-200,-200,200,4),(-200,16,200,200),
                                               (-200,4,22,16),(38,4,200,16)])
        choices, report = draw('joint-boundary')
        self.assertFalse(_overlap(choices[0][4],choices[1][4],2))
        self.assertEqual([[0,1]],report['slot_completion']['conflicting_pairs'])
        for record,item in zip(records,choices):
            self.assertLessEqual(labels.box_distance(item[4],record['owner_box']),37.5)
            self.assertFalse(any(_overlap(item[4],b,2) for b in owners.values()))
        self.assertEqual((choices,report),draw('joint-boundary'))

    def test_boundary_candidate_order_is_unchanged_with_an_available_budget(self):
        record,boxes=fixture()
        expected=list(labels.boundary_candidates(record,boxes,(),bounds,15))
        with patch.object(labels,'perf_counter',return_value=0.):
            actual=list(labels.boundary_candidates(record,boxes,(),bounds,15,deadline=1.))
        self.assertEqual(expected,actual)


if __name__=='__main__':unittest.main()
