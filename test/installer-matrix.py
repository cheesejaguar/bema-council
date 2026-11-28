"""Run one native packaging row with pinned predecessor, disposable prefix and offline npm."""
import argparse
import hashlib
import json
import os
import platform
import shutil
import signal
import socket
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PREDECESSORS = {
    '0452ad822f102f76fd71845edca8bd7fb4b10a5d2c6f54e2eb3c572139725924': '0.7.0-rc.1',
    'b5b425f31371f85aea9cd0f46665e7fe73953e1e41d1e4f72e85362dc6e425ea': '0.8.0-rc.1',
}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def network_denied():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM):
            return False
    except PermissionError:
        return True

def run(args, env, cwd, ok=True, reject_reason=None):
    result = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True, timeout=120)
    if (result.returncode == 0) != ok:
        raise RuntimeError(f'{args[0]} exited {result.returncode}\n{result.stderr}\n{result.stdout}')
    if reject_reason and (result.returncode != 1 or reject_reason not in result.stderr):
        raise RuntimeError(f'Unexpected downgrade rejection: {result.stderr}')
    return result.stdout.strip()

def main():
    args = argparse.ArgumentParser()
    args.add_argument('--previous-archive', required=True,type=Path)
    args.add_argument('--cache',required=True,type=Path)
    args.add_argument('--require-no-sockets',action='store_true')
    options = args.parse_args()
    cache = options.cache.resolve(strict=True)
    archive = options.previous_archive.resolve(strict=True)
    previous_sha = sha(archive)
    previous = PREDECESSORS.get(previous_sha)
    if not previous: raise ValueError('Previous archive checksum mismatch')
    guard = network_denied()
    if options.require_no_sockets and not guard: raise RuntimeError('Socket-denial guard missing')
    version = json.loads((ROOT/'package.json').read_text())['version']
    cases = []
    with tempfile.TemporaryDirectory(prefix='quorum-package-matrix-') as scratch:
        work = Path(scratch).resolve()
        home, prefix, fake = work/'home', work/'managed prefix', work/'other bin'
        home.mkdir(); fake.mkdir()
        env = {'PATH':os.environ['PATH'],'HOME':str(home),'npm_config_offline':'true',
               'npm_config_cache':str(cache),'QUORUM_PREFIX':str(prefix),'LC_ALL':'C'}
        bash = shutil.which('bash',path=env['PATH'])
        native = lambda *args: run(args,env,work)
        info = {'system':platform.system(),'kernel':platform.release(),'arch':platform.machine(),
                'node':native('node','-v'),'npm':native('npm','-v'),'bash':native(bash,'--version').splitlines()[0],
                'effectiveUid':os.geteuid(),'socketCreationDenied':guard,'npmCache':'prepopulated, offline',
                'candidate':version,'previous':previous,'previousArchiveSha256':previous_sha,
                'candidateLockSha256':sha(ROOT/'package-lock.json')}
        if platform.system() == 'Linux':
            release = platform.freedesktop_os_release()
            info['os'] = release.get('PRETTY_NAME')
            info['osVersion'] = release.get('DEBIAN_VERSION_FULL', release.get('VERSION_ID'))
            info['filesystem'] = (native('findmnt','-no','FSTYPE','-T',str(work)) if shutil.which('findmnt')
                                  else native('stat','-f','-c','%T',str(work)))
        elif platform.system() == 'Darwin':
            info['os'] = 'macOS '+platform.mac_ver()[0]
        old = work/'old'
        old.mkdir()
        with tarfile.open(archive) as stream:
            stream.extractall(old, filter="data")  # Only the fixed, locally verified release digest reaches extraction.
        source = old/'quorum'
        installer = [bash,str(ROOT/'install.sh')]
        install = lambda *args,ok=True,patch=None: run([*installer,*args],{**env,**(patch or {})},work,ok)
        launch = prefix/'bin/quorum'
        cli = lambda *args: native(str(launch),*args)
        # A clean extraction must support the one-command install and demo without a session or key.
        start = time.monotonic()
        install()
        first = cli('demo','--allow-fixture','--root',str(work/'sessions'))
        elapsed = round((time.monotonic()-start)*1000)
        assert cli('--version') == version
        session = Path(next(s[9:] for s in first.splitlines() if s.startswith('Session  ')))
        baseline = cli('replay',str(session))
        assert 'Verdict  adopt' in baseline
        verify = cli('record','verify',str(ROOT/'evidence/v0.6-demo.quorum.json'))
        assert json.loads(verify)['verdicts']['adopt'] == 1
        cases.append('fresh cached install, offline demo, session replay and portable checksum')
        foreign = fake/'quorum'
        foreign.write_text('#!/bin/sh\necho foreign-fixture\n'); foreign.chmod(0o755)
        shell = lambda path: run([bash,'--noprofile','--norc','-c','quorum --version'],{**env,'PATH':path},work)
        foreground = str(prefix/'bin')+os.pathsep+str(fake)+os.pathsep+env['PATH']
        background = str(fake)+os.pathsep+str(prefix/'bin')+os.pathsep+env['PATH']
        assert shell(foreground) == version and shell(background) == 'foreign-fixture'
        assert launch.lstat().st_uid == os.geteuid() and not launch.is_symlink()
        cases.append('PATH order, prefix with spaces and effective-user launcher ownership')
        gate = "import {supportsRuntime} from './src/install-state.mjs';console.log(JSON.stringify(process.argv.slice(1).map(supportsRuntime)))"
        boundaries = ['21.9.0','22.18.0','22.19.0','23.0.0','24.22.3']
        admission = json.loads(run(['node','--input-type=module','-e',gate,*boundaries],env,ROOT))
        assert admission == [False,False,True,True,True]
        info['simulatedVersionAdmission'] = dict(zip(boundaries,admission))

        target = prefix/'lib'/('quorum-'+version)
        extra = target/'retain-my-file'
        extra.write_text('local fixture')
        install('--uninstall',ok=False)
        assert extra.read_text() == 'local fixture' and launch.is_file()
        extra.unlink()
        installed_cli = target/'src/cli.ts'
        original = installed_cli.read_bytes()
        installed_cli.write_bytes(original+b'\n')
        install('--uninstall',ok=False); install('--upgrade',ok=False)
        assert installed_cli.read_bytes() == original+b'\n'
        installed_cli.write_bytes(original)
        saved_launcher = launch.read_bytes()
        launch.write_text('#!/bin/sh\necho user-launcher\n')
        install('--uninstall',ok=False)
        assert 'user-launcher' in launch.read_text()
        launch.write_bytes(saved_launcher)
        neighbor = prefix/'lib/user-content'; neighbor.write_text('keep')
        install('--uninstall',patch={'npm_config_cache':str(work/'empty-cache')})
        assert not launch.exists() and not target.exists() and neighbor.read_text() == 'keep'
        assert shell(foreground) == 'foreign-fixture'
        install()
        assert cli('replay',str(session)) == baseline
        cases.append('changed and foreign contents refused; active uninstall without cache, sessions retained, reinstall')
        install('--uninstall')
        run([bash,str(source/'install.sh')],env,work)
        assert cli('--version') == previous
        old_replay = cli('replay',str(session))
        # Stop the real installer during npm staging, before launcher activation.
        block = work/'block'; block.mkdir()
        marker = work/'ready'; shim = block/'npm'
        shim.write_text('#!/bin/sh\n: > "$QUORUM_TEST_READY"\nexec sleep 90\n'); shim.chmod(0o755)
        child = subprocess.Popen([*installer,'--upgrade'],start_new_session=True,cwd=work,
            env={**env,'PATH':str(block)+os.pathsep+env['PATH'],'QUORUM_TEST_READY':str(marker)},
            stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        try:
            for _ in range(400):
                if marker.exists() or child.poll() is not None: break
                time.sleep(0.025)
            if not marker.exists(): raise RuntimeError('Installer did not reach the staging fault point')
        finally:
            if child.poll() is None: os.killpg(child.pid,signal.SIGKILL)
            child.communicate(timeout=10)
        assert child.returncode == -signal.SIGKILL
        lock = prefix/'lib/.quorum-install.lock'
        assert int((lock/'pid').read_text()) == child.pid
        install('--upgrade',ok=False)
        assert cli('--version') == previous and cli('replay',str(session)) == old_replay
        quarantine = work/'recovery'; quarantine.mkdir()
        for item in (prefix/'lib').glob('.quorum-install.*'):
            item.rename(quarantine/item.name)
        assert (quarantine/'.quorum-install.lock/pid').read_text().strip() == str(child.pid)
        install('--upgrade',ok=False,patch={'npm_config_cache':str(work/'empty-cache')})
        assert cli('--version') == previous
        install('--upgrade')
        assert cli('--version') == version and cli('replay',str(session)) == old_replay
        cases.append('real killed installer, stale-lock refusal, inspected quarantine, empty-cache failure and retry')
        active_launcher = launch.read_bytes()
        active_receipt = sha(target/'.quorum-install-v1.json')
        inactive = sorted(p.name for p in (prefix/'lib').iterdir())
        reason = 'Refusing to downgrade Quorum.' if previous=='0.7.0-rc.1' else 'Refusing the requested release order.'
        run([bash,str(source/'install.sh'),'--upgrade'],env,work,ok=False,reject_reason=reason)
        assert launch.read_bytes()==active_launcher and sha(target/'.quorum-install-v1.json')==active_receipt
        assert sorted(p.name for p in (prefix/'lib').iterdir())==inactive
        assert cli('--version')==version and cli('replay',str(session))==old_replay
        install('--upgrade')  # Reverify every active package file against its receipt.
        cases.append('ordinary archived downgrade refused, launcher, release inventory and session replay preserved')
        legacy = prefix/'lib'/('quorum-'+previous)
        older_file = legacy/'src/cli.ts'; prior = older_file.read_bytes()
        older_file.write_bytes(prior+b'\n')
        install('--rollback',str(source),ok=False)
        assert cli('--version') == version and older_file.read_bytes() == prior+b'\n'
        older_file.write_bytes(prior)
        install('--rollback',str(source))
        assert cli('--version') == previous and cli('replay',str(session)) == old_replay
        assert cli('record','verify',str(ROOT/'evidence/v0.6-demo.quorum.json')) == verify
        install('--upgrade')
        install('--upgrade')
        assert cli('--version') == version
        install('--uninstall')
        assert legacy.exists() and neighbor.read_text() == 'keep' and not target.exists()
        cases.append('damaged rollback target refused; verified downgrade, retained upgrade, repeat upgrade, active-only uninstall')
        realdir = work/'untouched'; realdir.mkdir()
        linkprefix = work/'linked'; linkprefix.symlink_to(realdir,target_is_directory=True)
        install(ok=False,patch={'QUORUM_PREFIX':str(linkprefix)})
        nested = work/'nested';nested.mkdir(); (nested/'bin').symlink_to(realdir,target_is_directory=True)
        install(ok=False,patch={'QUORUM_PREFIX':str(nested)})
        shared=work/'writable';shared.mkdir();shared.chmod(0o777)
        install(ok=False,patch={'QUORUM_PREFIX':str(shared)})
        assert not list(realdir.iterdir()) and not list(shared.iterdir()) and not list(home.iterdir())
        cases.append('symlink and shared-writable destinations refused; shell profiles and home untouched')
        print(json.dumps({'format':'quorum-installer-matrix','version':1,'target':info,'passed':cases,
                          'cachedFreshInstallThroughDemoMs':elapsed},indent=2))
if __name__ == '__main__':
    main()
