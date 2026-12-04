import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { parse as parseYaml } from 'yaml';
import {
  ProjectConfigError,
  loadProject,
  saveProject,
  listProjects,
  addProject,
  removeProject,
  generateCompose,
  COMPOSE_MARKER,
  hasComposeMarker,
} from '../../src/core/project';
import type { DeployYaml } from '../../src/core/types';
import type { AppConfig } from '../../src/types';

/** 建临时项目目录并写入 deploy.yaml，返回目录 */
function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

function tmpDir(): string {
  return mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
}

function emptyConfig(projects: AppConfig['projects'] = []): AppConfig {
  return { servers: [], tunnels: [], projects };
}

/** 捕获 ProjectConfigError 并校验 field，返回错误供进一步断言 */
function expectProjectError(fn: () => unknown, field: string): ProjectConfigError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ProjectConfigError);
  const err = caught as ProjectConfigError;
  expect(err.field).toBe(field);
  return err;
}

describe('core/project loadProject 解析', () => {
  it('解析完整 compose 型 yaml，字段映射正确', () => {
    const dir = tmpProject(`name: web
type: compose
composeFile: docker-compose.prod.yml
services: [web, worker]
nginx:
  domain: web.example.com
  upstream: 127.0.0.1:3000
  ssl: acme
deploy:
  update: git-pull
  build: npm run build
  pre: ["echo pre"]
  post: ["echo post"]
healthUrl: http://127.0.0.1:3000/health
`);
    const d = loadProject(dir);
    expect(d.name).toBe('web');
    expect(d.type).toBe('compose');
    expect(d.composeFile).toBe('docker-compose.prod.yml');
    expect(d.services).toEqual(['web', 'worker']);
    expect(d.nginx).toEqual({ domain: 'web.example.com', upstream: '127.0.0.1:3000', ssl: 'acme' });
    expect(d.deploy).toEqual({ update: 'git-pull', build: 'npm run build', pre: ['echo pre'], post: ['echo post'] });
    expect(d.healthUrl).toBe('http://127.0.0.1:3000/health');
  });

  it('解析完整 image 型 yaml，字段映射正确', () => {
    const dir = tmpProject(`name: api
type: image
image: nginx:alpine
ports: ["127.0.0.1:18080:80"]
volumes: ["./data:/data"]
env:
  FOO: bar
  PORT: "8080"
`);
    const d = loadProject(dir);
    expect(d.name).toBe('api');
    expect(d.type).toBe('image');
    expect(d.image).toBe('nginx:alpine');
    expect(d.ports).toEqual(['127.0.0.1:18080:80']);
    expect(d.volumes).toEqual(['./data:/data']);
    expect(d.env).toEqual({ FOO: 'bar', PORT: '8080' });
  });

  it('解析完整 static 型 yaml，字段映射正确', () => {
    const dir = tmpProject(`name: site
type: static
root: /var/www/site
`);
    const d = loadProject(dir);
    expect(d.name).toBe('site');
    expect(d.type).toBe('static');
    expect(d.root).toBe('/var/www/site');
  });

  it('compose 型缺省 composeFile 补 docker-compose.yml', () => {
    const dir = tmpProject(`name: web
type: compose
`);
    const d = loadProject(dir);
    expect(d.composeFile).toBe('docker-compose.yml');
  });
});

describe('core/project loadProject 校验', () => {
  it('缺 name 抛 ProjectConfigError 且 field==="name"（先于 type 校验）', () => {
    const dir = tmpProject(`type: static
root: /var/www
`);
    expectProjectError(() => loadProject(dir), 'name');
  });

  it('缺 type 抛 ProjectConfigError 且 field==="type"', () => {
    const dir = tmpProject(`name: web
`);
    expectProjectError(() => loadProject(dir), 'type');
  });

  it('type 拼错（Docker）抛错并列出合法值', () => {
    const dir = tmpProject(`name: web
type: Docker
`);
    const err = expectProjectError(() => loadProject(dir), 'type');
    expect(err.message).toContain('compose');
    expect(err.message).toContain('image');
    expect(err.message).toContain('static');
  });

  it('image 型缺 image 抛 ProjectConfigError 且 field==="image"', () => {
    const dir = tmpProject(`name: api
type: image
`);
    expectProjectError(() => loadProject(dir), 'image');
  });

  it('static 型缺 root 抛 ProjectConfigError 且 field==="root"', () => {
    const dir = tmpProject(`name: site
type: static
`);
    expectProjectError(() => loadProject(dir), 'root');
  });

  it('nginx.domain 为空抛 ProjectConfigError 且 field==="nginx.domain"', () => {
    const dir = tmpProject(`name: web
type: static
root: /var/www
nginx:
  domain: ""
  ssl: none
`);
    expectProjectError(() => loadProject(dir), 'nginx.domain');
  });

  it('nginx.ssl 缺失/非法都抛 ProjectConfigError 且 field==="nginx.ssl"（终审 T3#2 捆绑补测）', () => {
    const missing = tmpProject(`name: web
type: static
root: /var/www
nginx:
  domain: web.example.com
`);
    expectProjectError(() => loadProject(missing), 'nginx.ssl');
    const invalid = tmpProject(`name: web
type: static
root: /var/www
nginx:
  domain: web.example.com
  ssl: tls
`);
    expectProjectError(() => loadProject(invalid), 'nginx.ssl');
  });

  it('image 型 image 为空白串抛 ProjectConfigError 且 field==="image"（trim 判定同 name 口径）', () => {
    const dir = tmpProject(`name: api
type: image
image: "   "
`);
    expectProjectError(() => loadProject(dir), 'image');
  });

  it('static 型 root 为空白串抛 ProjectConfigError 且 field==="root"（trim 判定同 name 口径）', () => {
    const dir = tmpProject(`name: site
type: static
root: "  "
`);
    expectProjectError(() => loadProject(dir), 'root');
  });

  it('deploy.update 拼错（gitpull）抛 ProjectConfigError 且 field==="deploy.update"（拼错不得静默跳过）', () => {
    const dir = tmpProject(`name: web
type: compose
deploy:
  update: gitpull
`);
    const err = expectProjectError(() => loadProject(dir), 'deploy.update');
    expect(err.message).toContain('git-pull');
  });

  it('deploy.update 缺失/null 与合法值都通过（缺失=跳过更新的计划口径保留）', () => {
    const noSection = loadProject(tmpProject(`name: web
type: compose
`));
    expect(noSection.deploy).toBeUndefined();
    const missing = loadProject(tmpProject(`name: web
type: compose
deploy:
  build: npm run build
`));
    expect(missing.deploy?.update).toBeUndefined();
    const nullish = loadProject(tmpProject(`name: web
type: compose
deploy:
  update:
`));
    expect(nullish.deploy?.update ?? undefined).toBeUndefined();
    const none = loadProject(tmpProject(`name: web
type: compose
deploy:
  update: none
`));
    expect(none.deploy?.update).toBe('none');
    const pull = loadProject(tmpProject(`name: web
type: compose
deploy:
  update: git-pull
`));
    expect(pull.deploy?.update).toBe('git-pull');
  });

  it('deploy.build 非字符串抛 ProjectConfigError 且 field==="deploy.build"', () => {
    const dir = tmpProject(`name: web
type: compose
deploy:
  build: [npm, run, build]
`);
    expectProjectError(() => loadProject(dir), 'deploy.build');
  });

  it('deploy.pre/post 非字符串数组抛 ProjectConfigError 且 field==="deploy.pre"/"deploy.post"', () => {
    const pre = tmpProject(`name: web
type: compose
deploy:
  pre: "echo hi"
`);
    expectProjectError(() => loadProject(pre), 'deploy.pre');
    const post = tmpProject(`name: web
type: compose
deploy:
  post: [1, 2]
`);
    expectProjectError(() => loadProject(post), 'deploy.post');
  });

  it('deploy.yaml 不存在抛 ProjectConfigError', () => {
    let caught: unknown;
    try {
      loadProject(tmpDir());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProjectConfigError);
    expect((caught as Error).message).toContain('deploy.yaml');
  });

  it('非对象 yaml 抛 ProjectConfigError', () => {
    const dir = tmpProject('just a scalar');
    let caught: unknown;
    try {
      loadProject(dir);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProjectConfigError);
    expect((caught as Error).message).toContain('deploy.yaml');
  });

  it('name 非法（非 slug 形状）在 loadProject 即拒（F4 前移校验防部分上线），field==="name"', () => {
    for (const name of ['MyApp', '-foo', 'a/b', 'a b', 'a.b', '']) {
      const dir = tmpProject(`name: ${JSON.stringify(name)}\ntype: static\nroot: /var/www\n`);
      expectProjectError(() => loadProject(dir), 'name');
    }
  });
});

describe('core/project generateCompose', () => {
  it('渲染 image 型：含 image/ports/volumes/env 键', () => {
    const d: DeployYaml = {
      name: 'api',
      type: 'image',
      image: 'nginx:alpine',
      ports: ['127.0.0.1:18080:80'],
      volumes: ['./data:/data'],
      env: { FOO: 'bar' },
    };
    const out = generateCompose(d);
    expect(out).toContain('image');
    expect(out).toContain('ports');
    expect(out).toContain('volumes');
    expect(out).toContain('env'); // compose 中 env 的键名为 environment
    const parsed = parseYaml(out) as { services: Record<string, Record<string, unknown>> };
    const service = parsed.services['api'];
    expect(service['image']).toBe('nginx:alpine');
    expect(service['ports']).toEqual(['127.0.0.1:18080:80']);
    expect(service['volumes']).toEqual(['./data:/data']);
    expect(service['environment']).toEqual({ FOO: 'bar' });
  });

  it('非 image 型抛 ProjectConfigError 且 field==="type"', () => {
    const d: DeployYaml = { name: 'web', type: 'compose' };
    expectProjectError(() => generateCompose(d), 'type');
  });

  it('输出首行带 COMPOSE_MARKER 标记头；hasComposeMarker 判定有/无头文件（终审 M1 覆盖护栏）', () => {
    const d: DeployYaml = { name: 'api', type: 'image', image: 'nginx:alpine' };
    const out = generateCompose(d);
    expect(out.split('\n', 1)[0]).toBe(COMPOSE_MARKER);
    expect(hasComposeMarker(out)).toBe(true);
    expect(hasComposeMarker('services:\n  handmade: {}\n')).toBe(false);
    expect(hasComposeMarker('')).toBe(false);
  });

  it('hasComposeMarker 不再信任首行：前 10 行内含 marker 即认（M2-T2 A2）', () => {
    // marker 被挤到第 3 行（如运维加了头注释）仍认，不再误拒覆盖
    expect(hasComposeMarker(`# 运维头注释\n# 又一行\n${COMPOSE_MARKER}\nservices: {}\n`)).toBe(true);
    // 冲突按现语义：带 marker 即认，混杂手工内容不改变判定（覆盖护栏只认 marker）
    expect(hasComposeMarker(`${COMPOSE_MARKER}\n# 手工混杂内容\nservices:\n  handmade: {}\n`)).toBe(true);
    // 10 行窗口外的 marker 不认
    const deep = [...Array(12)].map((_, i) => `line ${i}`).join('\n');
    expect(hasComposeMarker(`${deep}\n${COMPOSE_MARKER}\n`)).toBe(false);
  });
});

describe('core/project listProjects', () => {
  it('对坏项目降级：一好一坏 → 两项，坏项 config===null 含 error', () => {
    const goodDir = tmpProject(`name: good
type: image
image: nginx:alpine
`);
    const badDir = tmpDir(); // 无 deploy.yaml
    const cfg = emptyConfig([
      { name: 'good', path: goodDir, deployDir: 'deploy' },
      { name: 'bad', path: badDir, deployDir: 'deploy' },
    ]);
    const rows = listProjects(cfg);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.name).toBe('good');
    expect(rows[0]!.config?.type).toBe('image');
    expect(rows[0]!.error).toBeUndefined();
    expect(rows[1]!.name).toBe('bad');
    expect(rows[1]!.config).toBeNull();
    expect(rows[1]!.error).toBeTruthy();
    expect(rows[1]!.error).toContain('deploy.yaml');
  });
});

describe('core/project addProject/removeProject', () => {
  it('往返：add 后 cfg.projects 含 {name,path}，remove 后为空', () => {
    const dir = tmpProject(`name: deploy-cli-test
type: image
image: nginx:alpine
`);
    const cfg1 = addProject(emptyConfig(), dir);
    expect(cfg1.projects).toHaveLength(1);
    expect(cfg1.projects[0]!.name).toBe('deploy-cli-test');
    expect(cfg1.projects[0]!.path).toBe(dir);
    const cfg2 = removeProject(cfg1, 'deploy-cli-test');
    expect(cfg2.projects).toHaveLength(0);
  });

  it('add 重复项目名抛错且不破坏原注册', () => {
    const dir1 = tmpProject(`name: dup
type: static
root: /a
`);
    const dir2 = tmpProject(`name: dup
type: static
root: /b
`);
    const cfg1 = addProject(emptyConfig(), dir1);
    let caught: unknown;
    try {
      addProject(cfg1, dir2);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('dup');
    expect(cfg1.projects).toHaveLength(1);
    expect(cfg1.projects[0]!.path).toBe(dir1);
  });

  it('同 path 二次 add（中途改 deploy.yaml 名）抛错拒绝（终审 T3#2 捆绑补测：路径已注册不看名字）', () => {
    const dir = tmpProject(`name: first
type: static
root: /a
`);
    const cfg1 = addProject(emptyConfig(), dir);
    expect(cfg1.projects).toHaveLength(1);
    writeFileSync(resolve(dir, 'deploy.yaml'), `name: second
type: static
root: /b
`, 'utf-8');
    let caught: unknown;
    try {
      addProject(cfg1, dir);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('路径已注册');
    expect(cfg1.projects).toHaveLength(1);
  });

  it('remove 未注册项目名抛错', () => {
    let caught: unknown;
    try {
      removeProject(emptyConfig(), 'ghost');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('ghost');
  });

  it('addProject 核心层 resolve(dir) 归一：非规范路径与规范路径视为同一注册（M2-T2 #9）', () => {
    const dir = tmpProject(`name: first
type: image
image: nginx:alpine
`);
    const messy = `${dir}/subdir/..`;

    const cfg1 = addProject(emptyConfig(), messy);
    expect(cfg1.projects[0]!.path).toBe(resolve(dir));
    // 改名后再以规范路径重复注册：路径归一后命中「路径已注册」（重名检查先于路径检查，改名以隔离）
    writeFileSync(resolve(dir, 'deploy.yaml'), `name: second
type: image
image: nginx:alpine
`, 'utf-8');
    expect(() => addProject(cfg1, dir)).toThrow(/路径已注册/);

    // 反向：先规范后非规范，同样命中
    const cfg2 = addProject(emptyConfig(), dir);
    writeFileSync(resolve(dir, 'deploy.yaml'), `name: third
type: image
image: nginx:alpine
`, 'utf-8');
    expect(() => addProject(cfg2, messy)).toThrow(/路径已注册/);
    expect(cfg2.projects[0]!.path).toBe(dir);
  });
});

describe('core/project saveProject', () => {
  it('写出的 deploy.yaml 可被 loadProject 读回（含 composeFile 缺省补全）', () => {
    const dir = tmpDir();
    saveProject(dir, { name: 'x', type: 'compose' });
    const d = loadProject(dir);
    expect(d.name).toBe('x');
    expect(d.type).toBe('compose');
    expect(d.composeFile).toBe('docker-compose.yml');
  });
});
