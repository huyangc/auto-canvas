"""A wrong GT/port pairing must never become a layout-mining observation."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT/'tools')]
from layout_corpus_support import audit_export, point, graph_key, equivalent, stratified_order
from rsi_experiment import typed_graph
from netlist2schematic.netlist.netlist_core import parse_netlist
from layout_corpus_mine import module_motif, quantiles


def example():
    inventory = [dict(id='a', reference='M1', symbol='nmos'),
                 dict(id='b', reference='R1', symbol='resistor')]
    ports = [('a','D','out'),('a','G','in'),('a','S','vss'),('b','1','out'),('b','2','vss')]
    nets = [dict(id=n, baseNetIds=[n]) for n in ('out','in','vss')]
    export = dict(status='ready', cell=None, inventory=inventory, terminal_partition_preserved=True,
        ir=dict(topCellId='main', cells=[dict(id='main',instances=[
            dict(id='a',reference='M1',nodes=[dict(pinName=p,netName=n) for d,p,n in ports if d=='a']),
            dict(id='b',reference='R1',nodes=[dict(pinName=p,netName=n) for d,p,n in ports if d=='b'])])]),
        gt=dict(nets=nets,terminals=[dict(instanceId=d,pinName=p,netId=n,at=dict(x=i*10,y=0))
                                    for i,(d,p,n) in enumerate(ports)]))
    project=dict(topDocumentId='main',documents=[dict(id='main',instances=[
        dict(id='a',coordinate=[0,0]),dict(id='b',coordinate=[0,-100])])])
    return export, project


class CorpusContractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name)/'input.cir'
        self.path.write_text('* fixture\n.model n NMOS\nM1 out in vss vss n\nR1 out vss 1k\n.end\n')

    def tearDown(self):
        self.tmp.cleanup()

    def test_native_ports_positions_and_identity_are_preserved(self):
        export,project=example()
        devs,audit=audit_export(export,project,self.path)
        self.assertEqual(len(devs),2)
        self.assertEqual(audit['placements']['M1']['position'],(0,0))
        self.assertEqual(audit['profile'],'mos_with_passives')
        self.assertEqual(len(audit['terminals']),5)

    def test_wrong_missing_or_duplicate_gt_terminal_is_rejected(self):
        for mode in ('wrong_net','missing','duplicate','moved_to_wrong_instance'):
            export,project=example()
            if mode=='wrong_net':export['gt']['terminals'][0]['netId']='in'
            elif mode=='missing':export['gt']['terminals'].pop()
            elif mode=='duplicate':export['gt']['terminals'].append(export['gt']['terminals'][0])
            else:export['gt']['terminals'][0]['instanceId']='missing'
            with self.subTest(mode=mode),self.assertRaises(ValueError):
                audit_export(export,project,self.path)

    def test_export_claim_alone_cannot_hide_rewired_netlist(self):
        export,project=example()
        self.path.write_text('.model n NMOS\nM1 out in vss vss n\nR1 in vss 1k\n.end\n')
        with self.assertRaisesRegex(ValueError,'pin_connection_changed'):
            audit_export(export,project,self.path)

    def test_unsupported_blackbox_and_nonfinite_pose_are_not_silently_ignored(self):
        export,project=example();export['inventory'].append(dict(id='x',symbol='switch'))
        with self.assertRaisesRegex(ValueError,'unsupported_symbols'):audit_export(export,project,self.path)
        export,project=example();project['documents'][0]['instances'][0]['coordinate'][0]=float('nan')
        with self.assertRaisesRegex(ValueError,'nonfinite'):audit_export(export,project,self.path)

    def test_graph_dedup_ignores_names_but_preserves_pin_roles_and_types(self):
        a=parse_netlist(self.path)
        self.path.write_text('.model n NMOS\nRother otherout vss 9k\nMother otherout otherin vss vss n\n.end\n')
        b=parse_netlist(self.path)
        ga,gb=typed_graph(a),typed_graph(b)
        self.assertEqual(graph_key(ga),graph_key(gb));self.assertTrue(equivalent(ga,gb))
        b['Mother']['d'],b['Mother']['g']=b['Mother']['g'],b['Mother']['d']
        self.assertFalse(equivalent(ga,typed_graph(b)))
        b=deepcopy(a);b['R1']['type']='C'
        self.assertFalse(equivalent(ga,typed_graph(b)))
        self.assertTrue(equivalent(typed_graph(a,relaxed=True),typed_graph(b,relaxed=True)))

    def test_catalog_sampling_is_stratified_without_title_based_matching(self):
        entries=[dict(id='ag-'+str(i),componentCount=5,name='title') for i in range(8)]
        entries.append(dict(id='ct-3',componentCount=18,name='another'))
        before=deepcopy(entries);a=list(stratified_order(entries,'seed'))
        self.assertEqual(entries,before)
        self.assertEqual(a,list(stratified_order(list(reversed(entries)),'seed')))
        self.assertIn('ct-3',[e['id'] for e in a[:2]])
        for entry in entries:entry['name']='completely different description'
        self.assertEqual([e['id'] for e in a],[e['id'] for e in stratified_order(entries,'seed')])

    def test_feedback_boundary_is_not_confused_with_inline_or_ground_attachment(self):
        parts={'a':dict(symbol='nmos'),'b':dict(symbol='pnp')}
        group=dict(role='bridge',ends=['u','v'],anchors={'u':[['a','G']],'v':[['a','D']]})
        self.assertEqual(module_motif(group,parts),'local_feedback')
        group['anchors']['v']=[['b','C']]
        self.assertEqual(module_motif(group,parts),'control_bridge')
        group['role']='source_inline'
        self.assertEqual(module_motif(group,parts),'internal_series')
        group['anchors']['v']=[]
        self.assertEqual(module_motif(group,parts),'tail_attachment')

    def test_missing_measurements_remain_unknown(self):
        self.assertIsNone(quantiles([None,None]))
        self.assertEqual(quantiles([None,3,7])['median'],5)
        self.assertEqual(quantiles([None,3,7])['n'],2)


if __name__=='__main__':unittest.main()
