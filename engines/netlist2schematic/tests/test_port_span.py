"""Relieve long one-sided connections while enumerating whole branch orders."""
from copy import deepcopy
import os
import unittest
from unittest.mock import patch

from netlist2schematic.plugins.organization import branch_layout, port_span
from tests.test_branch_organization import frame, mos, sp


def network(links):
    contract, interfaces = {}, []
    for i, (nodes, evidence) in enumerate(links):
        net = 'connection-' + str(i)
        terminals = []
        for n in nodes:
            port = 'terminal-' + str(i)
            contract.setdefault(n, {'nodes': {}})['nodes'][port] = net
            terminals.append((n, port))
        interfaces.append(dict(regions=list(nodes), net=net, terminals=terminals,
                               ordering_evidence=evidence))
    return dict(interfaces=interfaces, terminal_contract=contract)


def proposals(plan, order='abcde', deadline=None):
    return list(port_span.near_neighbors(plan, [order], deadline))


class PortSpanTests(unittest.TestCase):
    def test_incomplete_and_duplicate_orders_are_not_complete_region_plans(self):
        plan = network([('ae', True), ('be', False)])
        offers = port_span.near_neighbors(plan, ['abcd', 'abbcde', 'abcde'], None)
        self.assertEqual(list(offers), [tuple('abecd')])

    def test_two_real_contacts_pull_a_remote_region_without_crossing_its_neighbors(self):
        plan = network([('ae', True), ('be', False)])
        original = deepcopy(plan)
        self.assertEqual(proposals(plan), [tuple('abecd')])
        self.assertEqual(proposals(plan, 'edcba'), [tuple('dceba')])
        self.assertEqual(plan, original)
        self.assertEqual(proposals(plan, 'abecd'), [])
        self.assertEqual(proposals(plan, deadline=0), [])

    def test_do_not_infer_membership_from_a_gate_or_an_artificial_affinity(self):
        self.assertFalse(proposals(network([('ae', False), ('be', False)])))
        self.assertFalse(proposals(network([('abe', True)])))
        self.assertFalse(proposals(network([('ac', True), ('ce', False)])))
        plan = network([('ae', True), ('be', False)])
        plan['interfaces'][0]['net'] = 'inferred-affinity'
        self.assertFalse(proposals(plan))
        plan['interfaces'][0] = deepcopy(plan['interfaces'][1])
        plan['interfaces'][0]['ordering_evidence'] = True
        self.assertFalse(proposals(plan))

    def test_fanout_counts_one_interval_and_region_names_are_irrelevant(self):
        self.assertEqual(port_span._cost('abcde', ['abe', 'dc']), (5, 2))
        names = ['Q', 'x', '4', 'z', 'K']
        plan = network([('xK', False), ('KQ', True)])
        self.assertEqual(proposals(plan, names), [tuple('QxK4z')])

    def test_real_branch_builder_keeps_the_previous_orders_as_a_prefix(self):
        devices = {
            'a': mos('out', 'clock', '0'), 'b': mos('node', 'sense', '0'),
            'c': mos('drain', 'g', '0'), 'd': mos('other', 'tap', '0'),
            'e': mos('node', 'clock', '0'),
        }
        positions = {k: (0, i) for i, k in enumerate(devices)}
        pl, cc, nn, ii, ss = frame(devices, positions, [])
        plan = branch_layout.build_plan(sp.par, pl, cc, nn, ii, devices, ss)
        original = deepcopy(pl.cell_of)
        with patch.dict(os.environ, {port_span.FLAG: 'off'}):
            prior = list(branch_layout._orders(pl, ii, plan))
        with patch.dict(os.environ, {port_span.FLAG: port_span.MODE}):
            current = list(branch_layout._orders(pl, ii, plan))
        self.assertEqual(current[:len(prior)], prior)
        self.assertEqual(len(current), len(set(current)))
        self.assertIn(tuple(plan['ownership'][k] for k in 'abecd'), current)
        self.assertEqual(original, pl.cell_of)
