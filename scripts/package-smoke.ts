import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { compileRepository } from './http-fixture';
import { goModulePath, pythonVersion } from './release/state';

const exec = promisify(execFile);
const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), 'lmspeed-package-smoke-'));
const fixture = join(temp, 'api.json');
const run = async (cmd: string, args: string[], cwd = root) => {
  const { stdout } = await exec(cmd, args, {
    cwd,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 300_000,
  });
  if (stdout) process.stdout.write(stdout);
};
const { version } = JSON.parse(await readFile('release.json', 'utf8')) as {
  version: string;
};

try {
  await writeFile(fixture, JSON.stringify(compileRepository().api));
  await run('pnpm', [
    '--filter',
    '@lmspeed/models',
    'pack',
    '--pack-destination',
    temp,
  ]);
  const npm = join(temp, `lmspeed-models-${version}.tgz`);
  const js = join(temp, 'javascript');
  await mkdir(js);
  await writeFile(
    join(js, 'package.json'),
    '{"private":true,"type":"module"}\n',
  );
  await run('pnpm', ['add', npm], js);
  const jsCode = `const catalog = Catalog.fromJson(readFileSync(${JSON.stringify(fixture)}, 'utf8'));
if (SDK_VERSION !== ${JSON.stringify(version)} || catalog.getModel('openai/gpt-5.6-sol')?.name !== 'GPT-5.6 Sol') throw new Error('Invalid installed SDK');\n`;
  await writeFile(
    join(js, 'smoke.mjs'),
    "import { Catalog, SDK_VERSION } from '@lmspeed/models';\nimport { readFileSync } from 'node:fs';\n" +
      jsCode,
  );
  await writeFile(
    join(js, 'smoke.cjs'),
    "const { Catalog, SDK_VERSION } = require('@lmspeed/models');\nconst { readFileSync } = require('node:fs');\n" +
      jsCode,
  );
  await run('node', ['smoke.mjs'], js);
  await run('node', ['smoke.cjs'], js);
  const types =
    "import { Catalog, type Model } from '@lmspeed/models';\nexport function read(json: string): Model | undefined { return Catalog.fromJson(json).getModel('openai/gpt-5.6-sol'); }\n";
  await writeFile(join(js, 'types.mts'), types);
  await writeFile(join(js, 'types.cts'), types);
  await run(
    'node',
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--module',
      'NodeNext',
      '--target',
      'ES2022',
      'types.mts',
      'types.cts',
    ],
    js,
  );

  await run('uv', ['build', '--project', 'sdk/python', '--out-dir', temp]);
  const wheel = join(
    temp,
    `lmspeed_models-${pythonVersion(version)}-py3-none-any.whl`,
  );
  const sdist = join(temp, `lmspeed_models-${pythonVersion(version)}.tar.gz`);
  const py = join(temp, 'python');
  await run('uv', ['venv', '--python', '3.12', py]);
  await run('uv', [
    'pip',
    'install',
    '--python',
    join(py, 'bin/python'),
    wheel,
  ]);
  await run(
    join(py, 'bin/python'),
    [
      '-c',
      `from lmspeed_models import Catalog, __version__;from pathlib import Path;c=Catalog.from_json(Path(${JSON.stringify(fixture)}).read_bytes());assert __version__==${JSON.stringify(pythonVersion(version))};assert c.get_model('openai/gpt-5.6-sol')['name']=='GPT-5.6 Sol'`,
    ],
    temp,
  );

  await run('cargo', [
    'package',
    '--locked',
    '--manifest-path',
    'sdk/rust/Cargo.toml',
    '--allow-dirty',
  ]);
  const crate = resolve(
    `sdk/rust/target/package/lmspeed-models-${version}.crate`,
  );
  const rust = join(temp, 'rust');
  await mkdir(join(rust, 'src'), { recursive: true });
  await writeFile(
    join(rust, 'Cargo.toml'),
    `[package]\nname="lmspeed-install-smoke"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nlmspeed-models={path=${JSON.stringify(crate.replace(/\.crate$/, ''))}}\n`,
  );
  await writeFile(
    join(rust, 'src/main.rs'),
    `fn main(){let raw=std::fs::read_to_string(${JSON.stringify(fixture)}).unwrap();let c=lmspeed_models::Catalog::from_json(&raw).unwrap();assert_eq!(lmspeed_models::VERSION,${JSON.stringify(version)});assert_eq!(c.get_model("openai/gpt-5.6-sol",None).unwrap()["name"],"GPT-5.6 Sol");}\n`,
  );
  await run('cargo', ['run', '--quiet'], rust);

  const go = join(temp, 'go');
  const module = goModulePath(version);
  await mkdir(go);
  await writeFile(
    join(go, 'go.mod'),
    `module lmspeed-install-smoke\n\ngo 1.23.0\n\nrequire ${module} v${version}\n\nreplace ${module} => ${JSON.stringify(resolve('sdk/go'))}\n`,
  );
  await writeFile(
    join(go, 'main.go'),
    `package main\nimport("os"; models "${module}")\nfunc main(){raw,e:=os.ReadFile(${JSON.stringify(fixture)});if e!=nil{panic(e)};c,e:=models.LoadJSON(raw);if e!=nil{panic(e)};if models.Version!=${JSON.stringify(version)}||c.GetModel("openai/gpt-5.6-sol","")["name"]!="GPT-5.6 Sol"{panic("invalid Go module")}}\n`,
  );
  await run('go', ['run', '.'], go);

  const { stdout: goArchive } = await exec(
    'go',
    ['list', '-export', '-f', '{{.Export}}', module],
    { cwd: go },
  );
  const sizes = Object.fromEntries(
    await Promise.all(
      [
        ['npm', npm],
        ['wheel', wheel],
        ['sdist', sdist],
        ['crate', crate],
        ['goArchive', goArchive.trim()],
      ].map(async ([name, file]) => [name, (await stat(file)).size]),
    ),
  );
  process.stdout.write(
    `${JSON.stringify({
      verified: ['npm ESM/CJS', 'Python wheel', 'Rust crate', 'Go module'],
      artifactBytes: sizes,
    })}\n`,
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
