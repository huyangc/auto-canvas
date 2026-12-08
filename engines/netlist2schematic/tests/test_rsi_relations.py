from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_relations import inventory


def fixture():
    comps=[dict(id='a',symbol='nmos',nodes={'D':'left','G':'in1','S':'tail'}),
           dict(id='b',symbol='nmos',nodes={'D':'right','G':'in2','S':'tail'}),
           dict(id='source',symbol='current-source',nodes={'+':'tail','-':'0'}),
           dict(id='load',symbol='resistor',nodes={'1':'left','2':'vdd'})]
    evidence={'structures':[dict(id='pair',kind='differential_pair',devices=['a','b'],roles={'tail':['source']})]}
    return {'components':comps},evidence


class InventoryTests(unittest.TestCase):
    def test_parallel_nodes_do_not_invent_a_placement_axis(self):
        doc,evidence=fixture()
        doc['components'].append(dict(id='parallel',symbol='capacitor',nodes={'1':'left','2':'vdd'}))
        r=inventory(doc,evidence,{'0','vdd'})
        self.assertIsNone(r['parallel'])
        self.assertEqual(len(r['audit']['parallel_groups']),1)
        self.assertNotIn('axis',r['audit']['parallel_groups'][0])

    def test_unique_host_and_confirmed_pair_have_auditable_ports(self):
        doc,evidence=fixture();r=inventory(doc,evidence,{'0','vdd'})
        self.assertEqual(r['leaf_pairs'][0]['members'],['a','b'])
        self.assertEqual(r['leaf_pairs'][0]['allowed_members'],['source'])
        self.assertEqual(r['terminal'][0]['host'],'a.D')
        self.assertEqual(r['terminal'][0]['attachment'],'load.1')
        self.assertEqual(r['terminal'][0]['axis'],'vertical')
        self.assertIsNone(r['series'])  # No invented chain direction.

    def test_common_supply_or_third_source_stays_unknown_not_zero(self):
        for mode in ('supply','third','no_tail'):
            doc,evidence=fixture()
            if mode=='supply':
                doc['components'][0]['nodes']['S']='0';doc['components'][1]['nodes']['S']='0'
            elif mode=='third':
                doc['components'].append(dict(id='third',symbol='nmos',nodes={'D':'z','G':'g','S':'tail'}))
            else:evidence['structures'][0]['roles']['tail']=[]
            r=inventory(doc,evidence,{'0','vdd'})
            self.assertIsNone(r['leaf_pairs']);self.assertTrue(r['audit']['unresolved'])

    def test_a_fork_is_not_a_coaxial_conduction_obligation(self):
        doc,evidence=fixture();doc['components'].append(dict(id='upper',symbol='pmos',nodes={'D':'left','G':'bias','S':'vdd'}))
        self.assertEqual(inventory(doc,evidence,{'0','vdd'})['alignment'],[])
        doc['components']=[c for c in doc['components'] if c['id']!='load']
        self.assertEqual(len(inventory(doc,evidence,{'0','vdd'})['alignment']),1)

    def test_reorder_and_coordinates_cannot_change_relation_inventory(self):
        doc,evidence=fixture();old=inventory(doc,evidence,{'0','vdd'})
        doc['components'].reverse()
        for c in doc['components']:c.update(center=[-1000,2000],orient=3)
        self.assertEqual(old,inventory(doc,evidence,{'0','vdd'}))

    def test_renaming_preserves_obligations_and_does_not_read_instance_patterns(self):
        doc,evidence=fixture();old=inventory(doc,evidence,{'0','vdd'})
        names={c['id']:'renamed'+str(i) for i,c in enumerate(doc['components'])}
        for c in doc['components']:
            c['id']=names[c['id']]
            c['nodes']={p:n if n in ('0','vdd') else 'net_'+n for p,n in c['nodes'].items()}
        evidence['structures'][0]['devices']=[names[n] for n in ('a','b')]
        evidence['structures'][0]['roles']['tail']=[names['source']]
        new=inventory(doc,evidence,{'0','vdd'})
        for category in ('leaf_pairs','alignment','order','terminal','parallel'):
            self.assertEqual(len(old[category]),len(new[category]))


if __name__=='__main__':unittest.main()
