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
