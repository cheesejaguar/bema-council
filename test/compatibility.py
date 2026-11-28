"""Version-one compatibility contract. Run only with the trusted previous local source archive."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import pty
import signal
import subprocess
import tarfile
import tempfile
import time
from review_fixture import make_fixture

ROOT = Path(__file__).resolve().parents[1]
PREVIOUS_SHA = 'b5b425f31371f85aea9cd0f46665e7fe73953e1e41d1e4f72e85362dc6e425ea'
SUMMARY = {'format':'quorum-verification','version':1,'status':'verified','exitCode':0,
           'recordVersion':1,'recordSha256':'292c39f86b866e9b494afc6745d38b3bc1a7ab747d5c70944f278a37b3c9d2ee',
           'entries':12,'verdicts':{'adopt':1,'revise':0,'undecided':0}}

def main():
    if not __debug__: raise RuntimeError('Assertions must be enabled')
    parser = argparse.ArgumentParser()
    parser.add_argument('--previous-archive',type=Path,required=True)
    parser.add_argument('--cli',type=Path,default=ROOT/'src/cli.ts')
    options = parser.parse_args()
    cli = options.cli.resolve(strict=True)
    archive = options.previous_archive.resolve(strict=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=PREVIOUS_SHA:
        raise ValueError('Expected the pinned v0.8.0-rc.1 local archive')
    with tempfile.TemporaryDirectory(prefix='quorum-contract-') as folder:
        work=Path(folder)
        home=work/'home'; home.mkdir()
        env={'PATH':os.environ['PATH'],'HOME':str(home)}
        def invoke(*args, status=0, source=cli):
            r=subprocess.run(['node',str(source),*map(str,args)],cwd=work,env=env,stdin=subprocess.DEVNULL,
                             capture_output=True,text=True,timeout=40)
            if r.returncode!=status: raise RuntimeError(f'{args} returned {r.returncode}\n{r.stderr}')
            return r
        old=work/'older'; old.mkdir()
        with tarfile.open(archive) as stream: stream.extractall(old, filter='data')
        older=old/'quorum/src/cli.ts'
        assert invoke('-V',source=older).stdout.strip()=='0.8.0-rc.1'
        version=json.loads((ROOT/'package.json').read_text())['version']
        assert invoke('-V').stdout==invoke('--version').stdout==version+'\n'
        help_text=invoke('--help').stdout
        assert invoke('-h').stdout==help_text
        for name in ['demo','review','provider-check','spend','ask','resume','replay','record','models','benchmark']:
            assert 'bma '+name in help_text
        for args in [('unknown',),('replay',),('review',),('ask','--live','synthetic'),('demo','--step')]:
            invoke(*args,status=1)
        root=work/'sessions'
        invoke('demo','--allow-fixture','--root',root,source=older)
        journal,=root.iterdir()
        files=sorted(journal.glob('[0-9]'*6+'.json'))
        original=[p.read_bytes() for p in files]
        decoded=list(map(json.loads,original))
        assert all(e['v']==2 and e['seq']==i and isinstance(e['roundId'],int) for i,e in enumerate(decoded,1))
        assert decoded[-1]['verdict']['outcome']=='adopt'
        transcript=invoke('replay',journal,source=older).stdout
        assert invoke('replay',journal).stdout==transcript
        invoke('resume',journal);invoke('resume',journal)
        assert [p.read_bytes() for p in sorted(journal.glob('[0-9]'*6+'.json'))]==original
        record=work/'old.quorum.json'
        preview=invoke('record','preview',journal,source=older)
        invoke('record','export',journal,'--approve',SUMMARY['recordSha256'],'--out',record,source=older)
        assert record.read_text()==preview.stdout==invoke('record','preview',journal).stdout
        assert record.read_bytes()==(ROOT/'evidence/v0.6-demo.quorum.json').read_bytes()
        assert invoke('record','replay',record).stdout==invoke('replay',record).stdout
        def verify(args, code, value):
            result=invoke('record','verify',*args,status=code)
            assert not result.stderr and len(result.stdout.splitlines())==1
            assert json.loads(result.stdout)==value
        verify([record],0,SUMMARY)
        for args,code,status in [([],2,'usage'),([work/'missing'],3,'unreadable'),([files[0]],1,'rejected')]:
            verify(args,code,{'format':'quorum-verification','version':1,'status':status,'exitCode':code})
        # Non-legacy future versions, sequence gaps, stale rounds and duplicate decisions are refused.
        head=decoded[0].copy();head['v']=99;files[0].write_text(json.dumps(head))
        invoke('replay',journal,status=1);files[0].write_bytes(original[0])
        files[1].unlink();invoke('replay',journal,status=1);files[1].write_bytes(original[1])
        final=decoded[-1].copy();final['roundId']=-1;files[-1].write_text(json.dumps(final))
        invoke('replay',journal,status=1);files[-1].write_bytes(original[-1])
        extra=decoded[-1].copy();extra['seq']+=1
        (journal/('{:06d}.json'.format(extra['seq']))).write_text(json.dumps(extra))
        invoke('replay',journal,status=1)
        portable=json.loads(record.read_bytes());portable.pop('sha256')
        clone=portable['entries'][-1].copy();clone['id']='n13';portable['entries'].append(clone)
        portable['sha256']=hashlib.sha256(json.dumps(portable,separators=(',',':')).encode()).hexdigest()
        duplicate=work/'duplicate.quorum.json';duplicate.write_text(json.dumps(portable,indent=2)+'\n')
        verify([duplicate],1,{'format':'quorum-verification','version':1,'status':'rejected','exitCode':1})
        assert 'openai/gpt-4.1-mini' in invoke('models','gpt-4.1-mini').stdout.splitlines()
        repo,patch=make_fixture(work)
        assert 'Verdict  revise' in invoke('review','--repo',repo,'--diff',patch,'--file','src/retry.ts','--check','fallback-zero','--root',root).stdout
        bench=invoke('benchmark','run','--root',work)
        bench_dir=next(x.removeprefix('Run directory  ') for x in bench.stdout.splitlines() if x.startswith('Run directory  '))
        invoke('benchmark','verify',bench_dir)
        mock=work/'mock';invoke('provider-check','--root',mock)
        receipt=json.loads(invoke('spend',next(mock.iterdir())).stdout)
        assert receipt['dispatches']==7 and receipt['actualProviderCalls']==0 and receipt['pending']==0
        # The operator interrupt handler is armed before topic publication; --step holds the boundary.
        tty_root=work/'paused'
        master,slave=pty.openpty()
        child=subprocess.Popen(['node',str(cli),'demo','--step','--root',str(tty_root)],
                               cwd=work,env=env,stdin=slave,stdout=slave,stderr=slave)
        try:
            end=time.monotonic()+12
            while not list(tty_root.glob('*/000002.json')):
                if time.monotonic()>end or child.poll() is not None: raise RuntimeError('PTY did not reach topic')
                time.sleep(0.01)
            child.send_signal(signal.SIGINT)
            assert child.wait(timeout=10)==130
        finally:
            if child.poll() is None: child.kill();child.wait()
            os.close(slave);os.close(master)
        invoke('replay',next(tty_root.iterdir()))
        assert not list(home.iterdir())
    print(json.dumps({'format':'quorum-compatibility','version':1,'candidate':version,
        'previousArchiveSha256':PREVIOUS_SHA,'verifiedExitCodes':[0,1,2,3,130],
        'journalVersion':2,'portableVersion':1,'summaryVersion':1,'oldReplayByteIdentical':True,
        'oldExportByteIdentical':True,'repeatedResumeUnchanged':True,'duplicateVerdictsRejected':True,
        'unknownSchemaRefused':True,'fixtures':['demo','diff review','benchmark','provider-check']},indent=2))

if __name__=='__main__': main()
