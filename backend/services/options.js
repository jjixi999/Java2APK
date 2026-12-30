'use strict';
// Per-project app settings chosen at upload time. The server validates them; the builder trusts nothing else.
const { z } = require('zod');

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const RESERVED = /(^|\.)(abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|null)(\.|$)/;

const APP = z.strictObject({
  orientation: z.enum(['auto', 'portrait', 'landscape']).default('auto'),
  statusBarColor: colour.default('#0B1020'),
  navBarColor: colour.default('#0B1020'),
  splashColor: colour.default('#0B1020'),
  splashMs: z.number().int().min(0).max(3000).default(0),
  internet: z.boolean().default(false),
  javascript: z.boolean().default(true),
  domStorage: z.boolean().default(true),
  zoom: z.boolean().default(false),
  externalLinks: z.enum(['block', 'browser', 'inapp']).default('block'),
});

const META = z.strictObject({
  name: z.string().trim().min(1).max(60).regex(/^[^<>\x00-\x1f]+$/).optional(),
  packageName: z.union([z.literal(''), z.string().max(100).regex(PACKAGE).refine((v) => !RESERVED.test(v), 'reserved word')]).default(''),
  versionName: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,29}$/).default('1.0'),
  versionCode: z.number().int().min(1).max(2100000000).default(1),
  description: z.string().max(1000).default(''),
  app: APP.default(() => APP.parse({})),
});

module.exports = { APP, META };
