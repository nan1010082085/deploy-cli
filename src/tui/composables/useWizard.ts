import { computed, reactive, ref, type ComputedRef, type Ref } from 'vue';
import { stringify as stringifyYaml } from 'yaml';
import {
  createManagedProject,
  generateCompose,
  managedComposeExists,
  managedDir,
} from '../../core/project';
import { isValidSlug } from '../../core/nginx';
import type { DeployYaml, ProjectType } from '../../core/types';

/** 向导三步（brief 冻结流程）：选类型→填输入→预览生成物→确认落盘 */
export type WizardStep = 'type' | 'form' | 'preview';

/** createManagedProject 输入（Task 3 冻结签名，逐字消费——字段映射见 toCreateInput） */
export type CreateInput = Parameters<typeof createManagedProject>[0];
/** createManagedProject 返回 */
export type CreateResult = { dir: string; config: DeployYaml };

/** 类型步选项（顺序=spec 6.1 compose|image|static） */
export const TYPE_OPTIONS: readonly { value: ProjectType; label: string; desc: string }[] = [
  { value: 'compose', label: 'compose', desc: '源码项目（自行准备 compose 文件放入托管目录）' },
  { value: 'image', label: 'image', desc: '现成镜像（向导生成 docker-compose.yml）' },
  { value: 'static', label: 'static', desc: '静态站点（nginx root 直出）' },
];

interface FieldSpec {
  key: string;
  label: string;
  placeholder: string;
}

/** 三类输入流（表单字段随类型增减） */
const FIELDS: Record<ProjectType, readonly FieldSpec[]> = {
  image: [
    { key: 'name', label: '项目名', placeholder: 'my-app（小写字母/数字/连字符）' },
    { key: 'image', label: '镜像', placeholder: 'nginx:alpine' },
    { key: 'ports', label: '端口映射', placeholder: '127.0.0.1:18080:80，多个逗号分隔（可空）' },
    { key: 'volumes', label: '卷映射', placeholder: './data:/data，多个逗号分隔（可空）' },
    { key: 'env', label: '环境变量', placeholder: 'FOO=bar, BAZ=qux（可空）' },
    { key: 'domain', label: '域名', placeholder: 'app.example.com（留空=不配置 nginx）' },
    { key: 'upstream', label: '代理目标', placeholder: '127.0.0.1:3000（配 nginx 时必填）' },
    { key: 'ssl', label: 'SSL', placeholder: 'none 或 acme（默认 none）' },
  ],
  compose: [
    { key: 'name', label: '项目名', placeholder: 'my-app（小写字母/数字/连字符）' },
    { key: 'services', label: '参与服务', placeholder: 'web, worker（可空=全部）' },
    { key: 'domain', label: '域名', placeholder: 'app.example.com（留空=不配置 nginx）' },
    { key: 'upstream', label: '代理目标', placeholder: '127.0.0.1:3000（配 nginx 时必填）' },
    { key: 'ssl', label: 'SSL', placeholder: 'none 或 acme（默认 none）' },
  ],
  static: [
    { key: 'name', label: '项目名', placeholder: 'my-app（小写字母/数字/连字符）' },
    { key: 'root', label: '站点根目录', placeholder: '/var/www/site' },
    { key: 'domain', label: '域名', placeholder: 'app.example.com（留空=不配置 nginx）' },
    { key: 'ssl', label: 'SSL', placeholder: 'none 或 acme（默认 none）' },
  ],
};

/** 表单字段 ViewModel（组件只吃 VM） */
export interface WizardFieldVm {
  key: string;
  label: string;
  placeholder: string;
  value: string;
  focused: boolean;
  error?: string;
}

export interface UseWizardOpts {
  /** 落盘执行面（默认 createManagedProject，Task 3 冻结签名；测试注入） */
  create?: typeof createManagedProject;
  /** compose 型就位检查（默认 managedComposeExists；测试注入）——concern④ 闸 */
  composeExists?: (name: string) => boolean;
  /** 落盘成功回调（面板转 emit created） */
  onCreated?: (result: CreateResult) => void;
  /** 向导关闭回调（面板转 emit close） */
  onClose?: () => void;
}

export interface UseWizardReturn {
  readonly step: Ref<WizardStep>;
  readonly projectType: Ref<ProjectType>;
  readonly typeSel: Ref<number>;
  readonly fields: ComputedRef<WizardFieldVm[]>;
  readonly fieldSel: Ref<number>;
  readonly message: Ref<string | undefined>;
  readonly guidance: ComputedRef<string[]>;
  readonly composeReady: Ref<boolean>;
  readonly targetDir: ComputedRef<string>;
  readonly previewYaml: ComputedRef<string>;
  readonly previewCompose: ComputedRef<string | undefined>;
  readonly confirmOpen: Ref<boolean>;
  readonly created: Ref<CreateResult | undefined>;
  /** 键名驱动（R16 keyName 归一后）：三步状态机入口 */
  handleKey(name: string): void;
  /** ConfirmModal y（落盘） */
  confirm(): void;
  /** ConfirmModal n */
  cancelConfirm(): void;
}

/** 逗号列表字段校验：空=无项；逐项过 check */
function listError(value: string, check: (seg: string) => string | undefined): string | undefined {
  if (value.trim() === '') return undefined;
  for (const part of value.split(',')) {
    const seg = part.trim();
    if (seg === '') return '存在空项，请去掉多余逗号';
    const err = check(seg);
    if (err !== undefined) return err;
  }
  return undefined;
}

/** 字段级校验（非法即时提示；镜像 core validate 口径：name slug/必填/值域） */
function fieldError(type: ProjectType, key: string, values: Record<string, string>): string | undefined {
  const value = values[key] ?? '';
  switch (key) {
    case 'name':
      if (value.trim() === '') return '项目名不能为空';
      if (!isValidSlug(value)) return '项目名非法：仅允许小写字母、数字与连字符且以字母数字开头';
      return undefined;
    case 'image':
      return value.trim() === '' ? '镜像不能为空（如 nginx:alpine）' : undefined;
    case 'root':
      return value.trim() === '' ? '静态站点根目录不能为空' : undefined;
    case 'ports':
      return listError(value, (seg) => (seg.includes(':') ? undefined : `端口映射非法: ${seg}（如 127.0.0.1:18080:80）`));
    case 'volumes':
      return listError(value, (seg) => (seg.includes(':') ? undefined : `卷映射非法: ${seg}（如 ./data:/data）`));
    case 'env':
      return listError(value, (seg) =>
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg) ? undefined : `环境变量非法: ${seg}（应为 KEY=VALUE）`,
      );
    case 'services':
      return listError(value, (seg) => (/^\S+$/.test(seg) ? undefined : `服务名非法: ${seg}（不得含空白）`));
    case 'domain':
      return undefined; // 留空=不配置 nginx
    case 'upstream':
      return (values['domain'] ?? '').trim() !== '' && type !== 'static' && value.trim() === ''
        ? '代理目标不能为空（如 127.0.0.1:3000）'
        : undefined;
    case 'ssl':
      if (value.trim() === '') return undefined; // 缺省 none
      return value.trim() === 'none' || value.trim() === 'acme' ? undefined : 'SSL 只支持 none 或 acme';
    default:
      return undefined;
  }
}

function splitList(value: string): string[] | undefined {
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  return items.length > 0 ? items : undefined;
}

function parseEnv(value: string): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  let seen = false;
  for (const part of value.split(',')) {
    const seg = part.trim();
    if (seg === '') continue;
    const eq = seg.indexOf('=');
    if (eq <= 0) continue;
    env[seg.slice(0, eq)] = seg.slice(eq + 1);
    seen = true;
  }
  return seen ? env : undefined;
}

/** 表单值 → createManagedProject input（Task 3 冻结签名逐字：name/type/image/ports/volumes/env/root/nginx/services） */
function toCreateInput(type: ProjectType, values: Record<string, string>): CreateInput {
  const input: CreateInput = { name: (values['name'] ?? '').trim(), type };
  // R19：services 仅 compose 型纳入——它是 compose 表单字段，跨类型切换后残留在 values 会静默带进
  // image/static 落盘（core R14/F10 注释明示的「静默错滤」：部署/状态按 service label 全等永不命中）
  if (type === 'compose') {
    const services = splitList(values['services'] ?? '');
    if (services !== undefined) input.services = services;
  }
  if (type === 'image') {
    input.image = (values['image'] ?? '').trim();
    const ports = splitList(values['ports'] ?? '');
    if (ports !== undefined) input.ports = ports;
    const volumes = splitList(values['volumes'] ?? '');
    if (volumes !== undefined) input.volumes = volumes;
    const env = parseEnv(values['env'] ?? '');
    if (env !== undefined) input.env = env;
  }
  if (type === 'static') input.root = (values['root'] ?? '').trim();
  const domain = (values['domain'] ?? '').trim();
  if (domain !== '') {
    const upstream = (values['upstream'] ?? '').trim();
    const ssl = (values['ssl'] ?? '').trim();
    input.nginx = {
      domain,
      ...(type !== 'static' && upstream !== '' ? { upstream } : {}),
      ssl: ssl === 'acme' ? 'acme' : 'none',
    };
  }
  return input;
}

/**
 * input → 预览 DeployYaml（键序=createManagedProject 落盘口径：validate 归一 +
 * saveProject 过滤 undefined；compose 型 composeFile 缺省追加在末尾）。
 * 预览文本与落盘 deploy.yaml 逐字一致由测试锚定。
 */
function toDeployYaml(input: CreateInput): DeployYaml {
  const d: DeployYaml = { name: input.name, type: input.type };
  if (input.services !== undefined) d.services = input.services;
  if (input.type === 'image') {
    d.image = input.image;
    d.ports = input.ports;
    d.volumes = input.volumes;
    d.env = input.env;
  }
  if (input.type === 'static') d.root = input.root;
  if (input.nginx !== undefined) d.nginx = input.nginx;
  if (input.type === 'compose') d.composeFile = 'docker-compose.yml';
  return d;
}

function toPreviewYaml(input: CreateInput): string {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(toDeployYaml(input))) {
    if (value !== undefined) out[key] = value;
  }
  return stringifyYaml(out);
}

/**
 * 创建向导数据面（M2-T6）：三步状态机 + 逐字消费 createManagedProject（Task 3 冻结签名）。
 * 落盘前必经预览步（生成物内容可见再确认，ConfirmModal）；输出路径恒托管目录。
 * concern④：compose 型缺 compose 文件不允许完成（二选一引导：放文件进托管目录 / 改走 image 型）。
 */
export function useWizard(opts: UseWizardOpts = {}): UseWizardReturn {
  const create = opts.create ?? createManagedProject;
  const composeExists = opts.composeExists ?? managedComposeExists;

  const step = ref<WizardStep>('type');
  const typeSel = ref(0);
  const projectType = ref<ProjectType>(TYPE_OPTIONS[0]!.value);
  const values = reactive<Record<string, string>>({});
  const fieldSel = ref(0);
  const message = ref<string | undefined>(undefined);
  const composeReady = ref(false);
  const confirmOpen = ref(false);
  const created = ref<CreateResult | undefined>(undefined);

  const fields = computed<WizardFieldVm[]>(() =>
    FIELDS[projectType.value].map((spec, i) => ({
      key: spec.key,
      label: spec.label,
      placeholder: spec.placeholder,
      value: values[spec.key] ?? '',
      focused: i === fieldSel.value,
      error: fieldError(projectType.value, spec.key, values),
    })),
  );

  const targetDir = computed(() => {
    try {
      return managedDir((values['name'] ?? '').trim());
    } catch {
      return '';
    }
  });

  const previewYaml = computed(() => toPreviewYaml(toCreateInput(projectType.value, values)));

  const previewCompose = computed(() => {
    const input = toCreateInput(projectType.value, values);
    if (input.type !== 'image') return undefined;
    try {
      return generateCompose(toDeployYaml(input));
    } catch {
      return undefined; // 预览步前 image 缺失，不渲染
    }
  });

  /** concern④ 二选一引导（compose 型预览步恒显） */
  const guidance = computed(() => {
    if (projectType.value !== 'compose') return [];
    const dir = targetDir.value || '~/.deploy-cli/projects/<name>';
    return [
      'compose 型需自行准备 compose 文件（二选一）:',
      `① mkdir -p ${dir} 并放入 ${dir}/docker-compose.yml，再按 c 重新检查（当前: ${composeReady.value ? '已就位' : '未就位'}）`,
      '② esc 返回上一步改选 image 型（向导自动生成 compose 文件）',
      ...(composeReady.value ? [] : ['未就位不允许创建：防止造出不可部署项目']),
    ];
  });

  function currentFieldKey(): string | undefined {
    return FIELDS[projectType.value][fieldSel.value]?.key;
  }

  function handleTypeKey(name: string): void {
    if (name === 'down' || name === 'j') typeSel.value = Math.min(typeSel.value + 1, TYPE_OPTIONS.length - 1);
    else if (name === 'up' || name === 'k') typeSel.value = Math.max(typeSel.value - 1, 0);
    else if (name === 'enter') {
      projectType.value = TYPE_OPTIONS[typeSel.value]!.value;
      fieldSel.value = 0;
      message.value = undefined;
      step.value = 'form';
    } else if (name === 'escape') opts.onClose?.();
  }

  function handleFormKey(name: string): void {
    const specs = FIELDS[projectType.value];
    const key = currentFieldKey();
    if (name === 'tab' || name === 'down') fieldSel.value = (fieldSel.value + 1) % specs.length;
    else if (name === 'up') fieldSel.value = (fieldSel.value - 1 + specs.length) % specs.length;
    else if (name === 'backspace') {
      if (key !== undefined) values[key] = (values[key] ?? '').slice(0, -1);
    } else if (name.length === 1) {
      // 表单步：可打印字符一律进输入框（j/k/q/数字均不触发导航/全局键——模态闸同时停用全局键）
      if (key !== undefined) values[key] = (values[key] ?? '') + name;
    } else if (name === 'enter') {
      const invalid = fields.value.filter((f) => f.error !== undefined);
      if (invalid.length > 0) {
        message.value = '存在非法输入，请修正标红字段后重试';
        return;
      }
      message.value = undefined;
      if (projectType.value === 'compose') composeReady.value = composeExists(values['name'] ?? '');
      step.value = 'preview';
    } else if (name === 'escape') step.value = 'type';
  }

  function handlePreviewKey(name: string): void {
    if (name === 'c' && projectType.value === 'compose') {
      composeReady.value = composeExists(values['name'] ?? '');
      message.value = undefined;
    } else if (name === 'enter') {
      if (projectType.value === 'compose' && !composeReady.value) {
        message.value = 'compose 文件未就位：请将 docker-compose.yml 放入托管目录（见上方二选一指引），或返回改选 image 型';
        return;
      }
      message.value = undefined;
      confirmOpen.value = true;
    } else if (name === 'escape') step.value = 'form';
  }

  function handleKey(name: string): void {
    if (confirmOpen.value) return; // 确认弹窗独占 y/n/enter/escape（ConfirmModal 处理）
    if (created.value !== undefined) {
      if (name === 'enter' || name === 'escape') opts.onClose?.();
      return;
    }
    if (step.value === 'type') handleTypeKey(name);
    else if (step.value === 'form') handleFormKey(name);
    else handlePreviewKey(name);
  }

  /** 落盘（ConfirmModal y）：走 createManagedProject；失败降级 message 留在预览步可重试 */
  function confirm(): void {
    confirmOpen.value = false;
    // R19 TOCTOU 兜底：compose 就位状态可能在预览后被改（文件被删）——落盘前复检，未就位不得创建
    if (projectType.value === 'compose' && !composeExists(values['name'] ?? '')) {
      composeReady.value = false;
      message.value = 'compose 文件未就位（状态已变化）：请重新放入后按 c 重检，再确认创建';
      return;
    }
    try {
      const result = create(toCreateInput(projectType.value, values));
      created.value = result;
      opts.onCreated?.(result);
    } catch (error) {
      message.value = error instanceof Error ? error.message : String(error);
    }
  }

  function cancelConfirm(): void {
    confirmOpen.value = false;
  }

  return {
    step,
    projectType,
    typeSel,
    fields,
    fieldSel,
    message,
    guidance,
    composeReady,
    targetDir,
    previewYaml,
    previewCompose,
    confirmOpen,
    created,
    handleKey,
    confirm,
    cancelConfirm,
  };
}
