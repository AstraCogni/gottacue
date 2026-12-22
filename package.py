#!/usr/bin/env python3
# Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE.
"""
GottaCue — release packager.

Builds, then copies the single-file app to dist/ under a name that makes sense
on someone's desktop.

The default output is one file and nothing else. The format reference and the
LLM prompts live INSIDE the app, so there are no docs to ship alongside it and
nothing that can get separated from it.

--zip exists only for the places that will not accept a bare .html — plenty of
mail systems and intranets strip or block them. It carries the same single file
plus a plain-text note, because on those systems the recipient often has no idea
what to do with what lands in their Downloads folder.

The rename is the whole point: docs/index.html has to keep that filename so
GitHub Pages can serve a live demo from docs/, but "index.html" is a terrible
thing to hand someone as a download.

Usage:
  python3 package.py                    # build + dist/GottaCue.html
  python3 package.py --no-build
  python3 package.py --name Prompter    # dist/Prompter.html
"""
import argparse
import os
import shutil
import subprocess
import sys

BASE = os.path.dirname(os.path.abspath(__file__))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--no-build', action='store_true')
    ap.add_argument('--name', default='GottaCue')
    ap.add_argument('--zip', action='store_true',
                    help='also write a zip, for systems that block .html attachments')
    args = ap.parse_args()

    if not args.no_build:
        subprocess.run([sys.executable, 'build.py'], cwd=BASE, check=True,
                       stdout=subprocess.DEVNULL)

    src = os.path.join(BASE, 'docs', 'index.html')
    if not os.path.exists(src):
        raise SystemExit('package: docs/index.html is missing — run build.py first')

    dist = os.path.join(BASE, 'dist')
    os.makedirs(dist, exist_ok=True)
    out = os.path.join(dist, f'{args.name}.html')
    shutil.copyfile(src, out)

    # A release asset that quietly depends on something is worse than no asset.
    html = open(out, encoding='utf-8').read()
    for leftover in ('<script src=', '<link rel="stylesheet"'):
        if leftover in html:
            raise SystemExit(f'package: {leftover!r} present — this file is not self-contained')

    kb = os.path.getsize(out) / 1024
    print(f'  dist/{args.name}.html   {kb:.1f} KB — self-contained, open it anywhere')

    if args.zip:
        import zipfile
        folder = f'{args.name}'
        note = (
            f"{args.name}\r\n"
            f"{'=' * len(args.name)}\r\n\r\n"
            "Your words. Your pace. Your cue.\r\n\r\n"
            "A teleprompter that runs entirely from one file.\r\n\r\n"
            "TO USE IT\r\n"
            f"  Double-click {args.name}.html. It opens in your browser.\r\n"
            "  Paste your script over the sample, then press PROMPT.\r\n\r\n"
            "There is nothing to install and no account. Your script stays on\r\n"
            "this machine. The only things that use the internet are in the\r\n"
            "optional Follow my voice setting: its online mode sends your\r\n"
            "microphone audio to the browser maker while you prompt, and its\r\n"
            "private mode has the browser download a speech pack once. The\r\n"
            "app says so where you switch them on.\r\n\r\n"
            "The Help button inside the app explains how to mark up a script,\r\n"
            "and has prompts you can paste into ChatGPT or Claude to have it\r\n"
            "formatted for you.\r\n\r\n"
            "Start recording BEFORE you press PROMPT: it plays sync tones you\r\n"
            "can line your cameras up on afterwards.\r\n\r\n"
            "GottaCue by AstraCogni. Free software under the GNU AGPL v3 or\r\n"
            "later: see LICENSE.txt and NOTICE.txt beside this note.\r\n"
        )
        zpath = os.path.join(dist, f'{args.name}.zip')
        with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
            z.write(out, f'{folder}/{args.name}.html')
            z.writestr(f'{folder}/START-HERE.txt', note)
            # Distributing the program means distributing its license with it.
            for legal in ('LICENSE', 'NOTICE'):
                with open(os.path.join(BASE, legal), encoding='utf-8') as fh:
                    z.writestr(f'{folder}/{legal}.txt', fh.read().replace('\n', '\r\n'))
        zkb = os.path.getsize(zpath) / 1024
        print(f'  dist/{args.name}.zip    {zkb:.1f} KB — for systems that block .html')


if __name__ == '__main__':
    main()
