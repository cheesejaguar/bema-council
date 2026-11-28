"""Kill the real CLI around the final decision write, resume twice, compare every event."""
import argparse
import json
import os
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path
from review_fixture import make_fixture

ROOT = Path(__file__).resolve().parents[1]
BOUNDARIES = ('before-file-sync', 'after-file-sync', 'before-rename', 'after-rename', 'after-directory-sync')

def execute(argv, env):
    result = subprocess.run(argv, env=env, cwd=ROOT, capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError(result.stderr or f'Unexpected exit {result.returncode}')
    return result.stdout

def events(directory):
    return {p.name:p.read_bytes() for p in sorted(directory.glob('[0-9]'*6+'.json'))}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--repetitions',type=int,default=7,choices=range(1,21))
    args = parser.parse_args()
    counts = {}
    with tempfile.TemporaryDirectory(prefix='quorum-decision-faults-') as temp:
        work = Path(temp).resolve()
        home = work/'home'
        home.mkdir()
        env = {'PATH':os.environ['PATH'], 'HOME':str(home)}
        node = shutil.which('node')
        cli = str(ROOT/'src/cli.ts')
        repo, patch = make_fixture(work)
        plans = {'adopt':['demo','--allow-fixture'], 'undecided':['demo'],
                 'revise':['review','--repo',str(repo),'--diff',str(patch),'--file','src/retry.ts','--check','fallback-zero']}
        for outcome, command in plans.items():
            (work/outcome).mkdir()
            output = execute([node, cli,*command,'--root',str(work/outcome)],env)
            original = Path(next(s[9:] for s in output.splitlines() if s.startswith('Session  ')))
            gold = events(original)
            last = max(gold)
            assert json.loads(gold[last])['verdict']['outcome'] == outcome
            counts[outcome] = {}
            for boundary in BOUNDARIES:
                for i in range(args.repetitions):
                    with tempfile.TemporaryDirectory(dir=work) as case:
                        journal = Path(case)
                        for name, data in gold.items():
                            if name != last: (journal/name).write_bytes(data)
                        resume = [cli,'resume',str(journal)]
                        child = subprocess.Popen([node,'--import',str(ROOT/'test/interrupt-verdict.mjs'),*resume],
                            cwd=ROOT,env={**env,'QUORUM_TEST_DECISION':str(journal/last),'QUORUM_TEST_BOUNDARY':boundary},
                            stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
                        _, err = child.communicate(timeout=45)
                        assert child.returncode == -signal.SIGKILL, err
                        writer = journal/'.writer'
                        assert int(writer.read_text()) == child.pid
                        assert (journal/last).exists() == (boundary in ('after-rename','after-directory-sync'))
                        # The test owns and has reaped this exact writer. Production recovery is manual.
                        writer.unlink()
                        execute([node,*resume],env)
                        assert events(journal) == gold, (outcome,boundary,i)
                        execute([node,*resume],env)
                        assert events(journal) == gold, (outcome,boundary,i,'second resume')
                counts[outcome][boundary] = args.repetitions
    print(json.dumps({'version':1,'scope':'single-host process death at final journal event','cases':counts,
        'runs':len(plans)*len(BOUNDARIES)*args.repetitions,'lostOrDuplicatedDecisions':0,
        'byteIdenticalEventStreamsAfterTwoResumes':True},indent=2))
if __name__ == '__main__':
    main()
