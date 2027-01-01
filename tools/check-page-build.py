"""Check that a page build leaves web/ as it stands.

Some pages in web/ are written by the generators in tools/pages/. A change made only in such a page is lost at the
next build, whether it was made by hand or by a script that goes through every page. At the end of 2026 a build would
have changed 28 pages: older privacy texts came back, and demo films and share pictures went missing. This check runs
the build on a copy and names each page the build would change.

Run: python tools/check-page-build.py
It writes only to a temporary folder and makes no network requests.
"""
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'web' / 'assets'


def skip(folder, names):
    """No generator reads the demo films or the speech packs, and they are most of the bytes in web/."""
    return {'demos', 'speech'} if pathlib.Path(folder) == ASSETS else {'__pycache__'}


def read(web):
    return {path.relative_to(web).as_posix(): path.read_bytes() for path in web.rglob('*') if path.is_file()}


def difference(page, built):
    """The first place where the build writes something else."""
    if page is None:
        return 'the build writes it, and web/ does not have it'
    if built is None:
        return 'the build removes it'
    page, built = page.decode('utf-8', 'replace'), built.decode('utf-8', 'replace')
    at = len(os.path.commonprefix([page, built]))
    start = max(0, at - 30)
    return 'it has\n      %a\n    and the build writes\n      %a' % (page[start:at + 70], built[start:at + 70])


def main():
    with tempfile.TemporaryDirectory(prefix='page-build-', ignore_cleanup_errors=True) as folder:
        copy = pathlib.Path(folder)
        for name in ('tools', 'web'):
            shutil.copytree(ROOT / name, copy / name, ignore=skip)
        before = read(copy / 'web')
        build = subprocess.run([sys.executable, str(copy / 'tools' / 'pages' / 'build.py')],
                               capture_output=True, text=True, encoding='utf-8', errors='replace')
        after = read(copy / 'web')
    if build.returncode != 0:
        print(build.stderr[-2000:].encode('ascii', 'replace').decode())
        print('check-page-build: the build failed')
        return 1
    changed = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
    for name in changed:
        print('  web/%s: %s' % (name, difference(before.get(name), after.get(name))))
    if changed:
        print('check-page-build: a build would change %d file(s). Put a change made in a page into its generator in '
              'tools/pages/.\nAfter a change in a generator, or in a page it copies from, run '
              'python tools/pages/build.py.' % len(changed))
        return 1
    print('check-page-build: 0 problems, a build leaves all %d pages as they are'
          % sum(1 for name in before if name.endswith('.html')))
    return 0


if __name__ == '__main__':
    sys.exit(main())
