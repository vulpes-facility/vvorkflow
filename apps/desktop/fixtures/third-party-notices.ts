/** The MIT License text of a sample package, with its copyright line. */
const mit = (holder: string) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

const packages = [
  ['@base-ui/react 1.9.0', 'MIT', '2025 Base UI contributors'],
  [
    '@codemirror/view 6.39.1',
    'MIT',
    '2018-2021 by Marijn Haverbeke and others',
  ],
  ['@tanstack/react-query 5.90.12', 'MIT', '2021-present Tanner Linsley'],
  ['@xterm/xterm 6.0.0', 'MIT', '2017-2019, The xterm.js authors'],
  ['react 19.3.1', 'MIT', 'Meta Platforms, Inc. and affiliates.'],
  ['zod 4.1.13', 'MIT', '2025 Colin McDonnell'],
]

/**
 * A short sample of the notices of a release, in the format of
 * `third-party/notices.mjs`, long enough to scroll.
 */
const sample = (product: string, more: string[] = []) => [
  `Third-party software in vvorkflow ${product}`,
  '',
  'Copyright (C) 2026 Chan-yeong Kang',
  '',
  'vvorkflow is free software: you can redistribute it and/or modify it',
  'under the terms of the GNU Affero General Public License, version 3 only,',
  'as published by the Free Software Foundation. It is distributed WITHOUT',
  'ANY WARRANTY; see the license for more details.',
  '',
  'This file lists the third-party software that this product includes,',
  'with the license of each, and ends with the license of vvorkflow.',
  '',
  '='.repeat(80),
  'Web interface',
  '='.repeat(80),
  '',
  ...packages.flatMap(([name, license, holder]) => [
    '-'.repeat(80),
    name,
    `License: ${license}`,
    '',
    mit(holder),
  ]),
  ...more,
  '='.repeat(80),
  'The license of vvorkflow',
  '='.repeat(80),
  '',
  '                    GNU AFFERO GENERAL PUBLIC LICENSE',
  '                       Version 3, 19 November 2007',
  '',
]

/** The notices of a release of the desktop app. */
export const sampleNoticesText = sample(
  '0.19.0, desktop app, with its engine',
).join('\n')

/** The notices of the Android app of the stories, with its libraries. */
export const androidNoticesText = sample('0.19.0, Android app', [
  '='.repeat(80),
  'Android libraries',
  '='.repeat(80),
  '',
  ...[
    'androidx.appcompat:appcompat 1.7.1',
    'androidx.webkit:webkit 1.14.0',
    'com.google.android.material:material 1.12.0',
  ].flatMap((name) => [
    '-'.repeat(80),
    name,
    'License: Apache-2.0',
    'https://cs.android.com/androidx/platform/frameworks/support',
    '',
  ]),
]).join('\n')

/** The reader of a release build. */
export const sampleNotices = async (): Promise<string | null> =>
  sampleNoticesText
/** The reader of a development build, which has no notices. */
export const noNotices = async (): Promise<string | null> => null
