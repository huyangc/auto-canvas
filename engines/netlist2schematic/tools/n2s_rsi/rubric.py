"""A bounded, deterministic source language for experimental judging.

Programs look like Python. No proposal is imported, compiled or executed as
Python. Only the nodes below have semantics. Each function sees anonymous
measurements from ONE group of ONE drawing, never a prediction or label.
"""

from __future__ import annotations

import ast
from functools import lru_cache
import math
from operator import add, ge, gt, le, lt, mul, sub
import re
from typing import NamedTuple

from n2s_judge.evidence import check, digest, packed
from n2s_judge.measure import AXES
from n2s_judge.release import champion

from . import signals

SCHEMA = "readability-source-v1"
CHANNELS = {
    "layout": ("block", "axis", "order", "access", "organization"),
    "routing": ("trace",),
    "presentation": ("label", "organization"),
}
BUDGET = dict(layout=60, routing=30, presentation=10)
NAME = re.compile(r"[a-z][a-z_0-9]{0,36}")
OPS = {ast.Add: add, ast.Sub: sub, ast.Mult: mul, ast.Lt: lt, ast.LtE: le, ast.Gt: gt, ast.GtE: ge}
CALLS = {"mean", "first", "minimum", "maximum", "clip", "abs"}
LIMIT = 16384


class Dimension(NamedTuple):
    name: str
    group: str
    axis: str
    weight: int
    expressions: tuple
    inputs: tuple


def _number(v):
    check(type(v) in (float, int) and -1e9 <= v <= 1e9 and math.isfinite(v),
          "rubric number must be finite and bounded")
    return float(v)


def _literal(node):
    check(isinstance(node, ast.Constant), "expected literal")
    return node.value


def _expression(node, allowed, used):
    if isinstance(node, ast.Name):
        check(node.id in allowed, "unknown or wrong-group observation")
        used.add(node.id)
        return ("read", node.id)
    if isinstance(node, ast.Constant):
        return ("literal", _number(node.value))
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        return ("neg", _expression(node.operand, allowed, used))
    if isinstance(node, ast.IfExp):
        return ("if", *(_expression(x, allowed, used) for x in (node.test, node.body, node.orelse)))
    if isinstance(node, ast.Call):
        check(isinstance(node.func, ast.Name) and node.func.id in CALLS and not node.keywords,
              "only numeric rubric functions are allowed")
        name = node.func.id
        check(1 <= len(node.args) <= (1 if name in ("clip", "abs") else 16), "invalid rubric arity")
        return (name, *(_expression(x, allowed, used) for x in node.args))
    if isinstance(node, ast.Compare):
        check(len(node.ops) == 1 and type(node.ops[0]) in OPS, "only simple ordered comparisons")
        left, right, op = node.left, node.comparators[0], type(node.ops[0])
    else:
        check(isinstance(node, ast.BinOp) and type(node.op) in (*OPS, ast.Div), "unsupported expression")
        left, right, op = node.left, node.right, type(node.op)
    return (op, _expression(left, allowed, used), _expression(right, allowed, used))


def _value(node, variables):
    op = node[0]
    if op == "read":
        return variables.get(node[1])
    if op == "literal":
        return node[1]
    x = _value(node[1], variables)
    if op == "if":
        return None if x is None else _value(node[2 if x else 3], variables)
    if op in ("neg", "abs", "clip"):
        if x is None:
            return None
        if op == "clip":
            return max(0.0, min(100.0, x))
        return abs(x) if op == "abs" else -x
    if op in ("minimum", "maximum", "mean", "first"):
        if op == "first":
            for item in node[2:]:
                if x is not None:
                    break
                x = _value(item, variables)
            return x
        available = [v for v in [x, *(_value(t, variables) for t in node[2:])] if v is not None]
        if not available:
            return None
        if op == "mean":
            return math.fsum(available) / len(available)
        return (max if op == "maximum" else min)(available)
    y = _value(node[2], variables)
    if x is None or y is None:
        return None
    if op == ast.Div:
        check(abs(y) > 1e-10, "unsafe rubric division")
        return _number(x / y)
    return _number(float(OPS[op](x, y)))


def _dimension(fn):
    check(isinstance(fn, ast.FunctionDef) and NAME.fullmatch(fn.name) and not fn.args.args
          and not fn.args.posonlyargs and not fn.args.kwonlyargs and not fn.args.vararg
          and not fn.args.kwarg and not fn.returns and not getattr(fn, "type_params", None)
          and len(fn.decorator_list) == 1 and isinstance(fn.body[-1], ast.Return),
          "each dimension needs a group decorator, no arguments and one final return")
    tag = fn.decorator_list[0]
    check(isinstance(tag, ast.Call) and isinstance(tag.func, ast.Name)
          and tag.func.id in BUDGET and len(tag.args) == 2 and not tag.keywords, "invalid group")
    group = tag.func.id
    weight, axis = map(_literal, tag.args)
    check(type(weight) is int and weight > 0 and axis in CHANNELS[group], "invalid weight or axis")
    parameters = signals.NAMES[group]
    names = set(parameters)
    statements = []
    used = set()
    for line in fn.body[:-1]:
        check(isinstance(line, ast.Assign) and len(line.targets) == 1
              and isinstance(line.targets[0], ast.Name), "expect single scalar assignment")
        local = line.targets[0].id
        check(NAME.fullmatch(local) and local not in names | CALLS, "invalid or repeated local")
        statements.append((local, _expression(line.value, names, used)))
        names.add(local)
    statements.append(("return", _expression(fn.body[-1].value, names, used)))
    inputs = tuple(sorted(used & parameters))
    check(inputs and names - parameters <= used, "use measured evidence and every local variable")
    return Dimension(fn.name, group, axis, weight, tuple(statements), inputs)


def _parse(text):
    check(isinstance(text, str) and 0 < len(text) <= LIMIT and text.isascii() and "\0" not in text,
          "expected a small ASCII formula source file")
    try:
        body = ast.parse(text)
        check(sum(1 for _ in ast.walk(body)) <= 1800, "oversized rule tree")
        stack = [(body, 0)]
        while stack:
            node, depth = stack.pop()
            check(depth <= 40, "excessively nested formula")
            stack.extend((c, depth + 1) for c in ast.iter_child_nodes(node))
    except (SyntaxError, RecursionError, OverflowError) as exc:
        raise ValueError("invalid or excessively nested source") from exc
    return body


@lru_cache(maxsize=16)
def program(source):
    raw = _parse(source)
    check(3 <= len(raw.body) <= 24, "expected 3..24 rubric dimensions")
    try:
        dims = tuple(_dimension(fn) for fn in raw.body)
    except RecursionError as exc:
        raise ValueError("excessively nested formula") from exc
    check(len({r.name for r in dims}) == len(dims), "duplicate dimension")
    check({k: sum(d.weight for d in dims if d.group == k) for k in BUDGET} == BUDGET,
          "keep group weights 60 / 30 / 10")
    return dims


def spec(text):
    tree = _parse(text)
    check(bool(tree.body), "empty rubric")
    start = tree.body.pop(0)
    check(isinstance(start, ast.Assign) and len(start.targets) == 1
          and isinstance(start.targets[0], ast.Name) and start.targets[0].id == "version",
          "first statement must name the proposal version")
    try:
        # Reject side effects, unsupported constructs and excessive depth before canonicalization.
        for node in tree.body:
            _dimension(node)
        source = ast.unparse(tree) + "\n"
    except RecursionError as exc:
        raise ValueError("excessively nested formula") from exc
    obj = dict(base=SCHEMA, version=_literal(start.value), source=source)
    resolve(obj)
    return obj


def resolve(obj):
    check(set(obj) == {"base", "version", "source"} and obj["base"] == SCHEMA
          and isinstance(obj["version"], str) and re.fullmatch(r"R4\.[0-9]{1,3}(?:-[A-Za-z0-9_.-]{1,44})?", obj["version"])
          and type(obj["source"]) is str, "invalid source proposal")
    from .version_git import public

    public(packed(obj))
    dims = program(obj["source"])
    check(ast.unparse(_parse(obj["source"])) + "\n" == obj["source"], "noncanonical source")
    weights = {k: sum(t.weight for t in dims if t.axis == k) for k in AXES}
    from .scoring import proposal

    reference = proposal()["conventions"]
    cfg = dict(version=obj["version"], source=obj["source"], schema=SCHEMA, weights=weights,
               budget=BUDGET.copy(), parent=champion()["id"], observer=signals.VOCABULARY,
               direction={k: reference[k] for k in ("schema", "support", "training")})
    cfg["id"] = digest(packed(cfg))
    return cfg


def evaluate(dim, inputs):
    """Missing observations propagate unless the program explicitly pools alternatives."""
    if not any(inputs.get(k) is not None for k in dim.inputs):
        return None
    values = {k: _number(inputs[k]) for k in dim.inputs if inputs.get(k) is not None}
    for name, expression in dim.expressions:
        values[name] = _value(expression, values)
    score = values["return"]
    if score is None:
        return None
    check(-1e-7 <= score <= 100.0000001, "dimension outside 0..100")
    return min(100.0, max(score, 0.0))
