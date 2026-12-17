"""Time-box the complete optional rendering, including any label retry.

This process only checks an already routed snapshot. It runs no layout or
routing and only publishes into its parent's disposable directory.
"""
import json
from pathlib import Path
import subprocess
import sys
from time import perf_counter


MAX_CHECK_SECONDS = 5.


def verify(path, power_rails, title, available):
    """Return the formal labels only after a complete successful export."""
    # Leave a margin for reaping the worker and removing the temporary tree.
    seconds = min(MAX_CHECK_SECONDS, available - .1)
    if seconds <= 0:
        raise TimeoutError
    until = perf_counter() + seconds
    args = [sys.executable, '-B', '-m', 'netlist2schematic.flow.corridor_check',
            str(path), power_rails, title, str(seconds)]
    with subprocess.Popen(args, cwd=Path(__file__).resolve().parents[2],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL,
                          creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)) as child:
        try:
            code = child.wait(timeout=max(0., until-perf_counter()))
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
            raise TimeoutError from None
        if code:
            raise OSError(f'Optional formal verification exited with status {code}')
    result = json.loads((path.parent/'checked.json').read_text(encoding='utf8'))
    if perf_counter() >= until:
        raise TimeoutError
    if 'error' in result:
        raise ValueError(result['error'])
    return result['labels']


def _worker(path, power_rails, title, seconds):
    from netlist2schematic.plugins.formal_output.formal_output import generate
    try:
        manifest = generate(path, path.parent/'formal', power_rails=power_rails,
                            rail_seconds=seconds, title=title)
    except ValueError as exc:
        result = {'error': str(exc)}
    else:
        result = {'labels': manifest['style']['labels']}
    (path.parent/'checked.json').write_text(json.dumps(result), encoding='utf8')


if __name__ == '__main__':
    _worker(Path(sys.argv[1]), sys.argv[2], sys.argv[3], float(sys.argv[4]))
