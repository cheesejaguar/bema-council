"""Exercise a bounded, one-shot I/O failure. No disk quotas or provider connections are used."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
# Each row is run with both errno values; no production fault option is installed.
PLAN = (
    ('reserved/ballot', 'partial-write'), ('spend-reserved/ballot', 'file-sync'),
    ('spend-reserved/ballot', 'directory-sync'), ('spend-settled/ballot', 'rename'),
    ('floor', 'directory-sync'), ('spend-reserved/speech', 'directory-sync'),
    ('delta', 'partial-write'), ('spend-settled/speech', 'file-sync'),
    ('yield', 'rename'), ('idle', 'partial-write'), ('idle', 'file-sync'),
    ('idle', 'rename'), ('idle', 'directory-sync'),
)

def command(script, args, env, status, preload=False):
    node = ['node']
    if preload:
        node += ['--import', str(ROOT/'test/write-error.mjs')]
    call = subprocess.run([*node,str(ROOT/script),*map(str,args)], env=env, cwd=ROOT,
                          timeout=45, capture_output=True, text=True)
    if call.returncode != status:
        raise RuntimeError(f'{args} returned {call.returncode}, expected {status}\n{call.stderr}')
    return call

def snapshot(session):
    return [p.read_bytes() for p in sorted(session.glob('[0-9]'*6+'.json'))]

def sends(capture):
    return len(capture.read_text().splitlines()) if capture.exists() else 0

def account(events):
    held, known, settled = {}, {}, {}
    for e in events:
        if e['type']=='spend-reserved':
            assert e['id'] not in held
            held[e['id']] = e['maximum']
        elif e['type']=='spend-settled':
            assert e['id'] in held and e['id'] not in settled
            settled[e['id']] = e['reported']
            if e['reported'] is not None:
                known[e['id']] = e['reported']
    uncertain = sum(v for k,v in held.items() if k not in known)
    return {'dispatches':len(held), 'reported':sum(known.values()), 'uncertainHeld':uncertain,
            'pending':len(held)-len(settled), 'unknown':len(settled)-len(known), 'exposure':sum(known.values())+uncertain}

def one(work, selector, boundary, code, followup=False, demo=False, restart_boundary=None, jev=False):
    home, root = work/'home', work/'sessions'
    home.mkdir()
    capture, audit = work/'sends', work/'fault'
    env = {'PATH':os.environ['PATH'],'HOME':str(home),'QUORUM_CAPTURE':str(capture)}
    before = []
    command_name = 'test/mock-cli.ts'
    args = ['provider-check','--root',root]
    if jev: args.append('--jev')
    if demo: args = ['demo','--allow-fixture','--root',root]
    if followup:
        command(command_name,args,env,0)
        session, = root.iterdir()
        before = snapshot(session)
        args = ['resume',session,'--topic','A second synthetic worksheet.']
    fault_env = dict(env, QUORUM_TEST_ROOT=str(root), QUORUM_TEST_SELECTOR=selector,
                     QUORUM_TEST_BOUNDARY=boundary, QUORUM_TEST_ERRNO=code, QUORUM_TEST_AUDIT=str(audit))
    failure=command(command_name,args,fault_env,1,True)
    assert code in failure.stderr, failure.stderr
    session, = root.iterdir()
    at_fault = json.loads(audit.read_text())
    record = at_fault['event']
    persisted = snapshot(session)
    assert hashlib.sha256(b''.join(persisted)).hexdigest() == at_fault['numberedSha256']
    assert persisted[:len(before)] == before
    expected_length = record['seq'] if boundary=='directory-sync' else record['seq']-1
    assert len(persisted)==expected_length
    if boundary=='directory-sync': assert json.loads(persisted[-1])==record
    after_error = sends(capture)
    assert after_error == at_fault['sendsAtFault']
    events = list(map(json.loads,persisted))
    def get_account():
        observed = json.loads(command(command_name,['spend',session],env,0).stdout)
        expected = account(events)
        assert all(observed[k]==v for k,v in expected.items())
        assert observed['actualProviderCalls']==observed['actualProviderSpendUsd']==0
        return expected
    budget = None if demo else get_account()
    if selector=='spend-reserved/ballot':
        assert after_error==0
        assert budget['pending']==int(boundary=='directory-sync')
    if selector in ('delta','spend-settled/speech','spend-reserved/speech'):
        assert budget['pending']>=1 and budget['uncertainHeld']>0
    if jev: assert budget['unknown']==1 and budget['pending']==0 and budget['uncertainHeld']==800
    completing = selector=='idle'
    if not completing:
        refused=command(command_name,['resume',session,'--topic','A follow-up'],env,1)
        assert 'Incomplete provider checkpoint.' in refused.stderr
    if restart_boundary:
        assert completing and boundary=='partial-write'
        restart_audit = work/'restart-fault'
        restart_code = 'ENOSPC' if code=='EIO' else 'EIO'
        broken_restart = dict(fault_env, QUORUM_TEST_AUDIT=str(restart_audit),
                              QUORUM_TEST_BOUNDARY=restart_boundary, QUORUM_TEST_ERRNO=restart_code)
        again = command(command_name,['resume',session],broken_restart,1,True)
        marker = json.loads(restart_audit.read_text())
        assert restart_code in again.stderr and marker['event']==record
        transient = snapshot(session)
        assert hashlib.sha256(b''.join(transient)).hexdigest()==marker['numberedSha256']
        assert transient[:len(persisted)]==persisted
        assert len(transient)==len(persisted)+int(restart_boundary=='directory-sync')
        assert marker['sendsAtFault']==sends(capture)==after_error
        if not demo: assert get_account()==budget
    for _ in range(2):
        recovered=command(command_name,['resume',session],env,0 if completing else 1)
        if not completing: assert 'Incomplete provider checkpoint.' in recovered.stderr
        command(command_name,['replay',session],env,0)
        current = snapshot(session)
        assert current[:len(persisted)]==persisted
        if completing and boundary!='directory-sync':
            assert len(current)==len(persisted)+1 and json.loads(current[-1])==record
        else:
            assert current==persisted
        decisions=[e['verdict'] for e in map(json.loads,current) if e.get('verdict')]
        prior=[e['verdict'] for e in map(json.loads,before) if e.get('verdict')]
        assert decisions == prior + ([record['verdict']] if completing else [])
        if not demo: assert get_account()==budget
        assert sends(capture)==after_error
    return {'selector':selector,'boundary':boundary,'errno':code,'mode':'demo' if demo else 'provider-check',
            'followup':followup,'mockJev':jev,'settledUnknown':None if demo else budget['unknown'],'faultOnRestart':restart_boundary,'transportSendsAtFault':after_error,'additionalMockSends':0,
            'verdictsBefore':len(prior),'verdictsAfter':len(decisions),'heldMicroUsd':None if demo else budget['uncertainHeld'],
            'pendingReservations':None if demo else budget['pending']}
def main():
    if not __debug__: raise RuntimeError('Assertions must be enabled')
    rows=[]
    for code in ('ENOSPC','EIO'):
        for selector,boundary in PLAN:
            with tempfile.TemporaryDirectory(prefix='quorum-write-error-') as folder:
                rows.append(one(Path(folder),selector,boundary,code))
        with tempfile.TemporaryDirectory(prefix='quorum-followup-error-') as folder:
            rows.append(one(Path(folder),'spend-settled/ballot','rename',code,followup=True))
        for second in ('file-sync','directory-sync'):
            with tempfile.TemporaryDirectory(prefix='quorum-restart-error-') as folder:
                rows.append(one(Path(folder),'idle','partial-write',code,restart_boundary=second))
        with tempfile.TemporaryDirectory(prefix='quorum-unknown-charge-') as folder:
            rows.append(one(Path(folder),'idle','partial-write',code,jev=True))
        for demo, followup in [(True,False),(False,True)]:
            for boundary in ('partial-write','directory-sync'):
                with tempfile.TemporaryDirectory(prefix='quorum-verdict-error-') as folder:
                    rows.append(one(Path(folder),'idle',boundary,code,followup,demo))
    print(json.dumps({'version':1,'method':'one bounded filesystem exception per subprocess',
        'cases':len(rows),'cleanRestartsPerCase':2,'additionalFaultedRestarts':sum(bool(r['faultOnRestart']) for r in rows),'lostCommittedVerdicts':0,'duplicatedVerdicts':0,
        'additionalMockSends':0,'releasedUncertainReservations':0,'rows':rows},indent=2))
if __name__=='__main__': main()
