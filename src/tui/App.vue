<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Box, Text, useApp } from '@vue-tui/runtime';
import ConfirmModal from './components/ConfirmModal.vue';
import ContainersPanel from './components/ContainersPanel.vue';
import DeployPanel from './components/DeployPanel.vue';
import OutputPanel from './components/OutputPanel.vue';
import ProjectsPanel from './components/ProjectsPanel.vue';
import ScriptsPanel from './components/ScriptsPanel.vue';
import StatusPanel from './components/StatusPanel.vue';
import StatusBar from './components/StatusBar.vue';
import TunnelsPanel from './components/TunnelsPanel.vue';
import WizardPanel from './components/WizardPanel.vue';
import { useContainers } from './composables/useContainers';
import { useDeployRun } from './composables/useDeployRun';
import { useHealth } from './composables/useHealth';
import { OVERLAY_KEY_HINTS, PANEL_IDS, PANEL_KEY_HINTS, PANEL_TITLES, useKeymap, type PanelId } from './composables/useKeymap';
import { useLogs } from './composables/useLogs';
import { useProjects } from './composables/useProjects';
import { useScripts } from './composables/useScripts';
import { useTunnels } from './composables/useTunnels';
import type { CreateResult } from './composables/useWizard';
import type { DeployScript } from '../types';

const { exit } = useApp();
const { logs, info, success, error: logError } = useLogs();
const { rows: projectRows, error: projectError, refresh: refreshProjects } = useProjects();
const {
  rows: containerRows,
  error: containerError,
  following,
  refresh: refreshContainers,
  restart,
  stop,
  remove,
  followLogs,
  stopFollowLogs,
} = useContainers();
const { rows: healthRows, error: healthError, refresh: refreshHealth } = useHealth();
const {
  projectName: deployProject,
  steps: deploySteps,
  lines: deployLines,
  running: deployRunning,
  done: deployDone,
  failedStep: deployFailedStep,
  start: startDeploy,
} = useDeployRun();
const {
  tunnels: tunnelRows,
  start: startTunnel,
  stop: stopTunnel,
  startAll: startAllTunnels,
  autoStart: autoStartTunnels,
  cleanup: cleanupTunnels,
  refresh: refreshTunnels,
} = useTunnels();
const {
  rows: scriptRows,
  running: scriptRunning,
  scan: scanScripts,
  run: runScript,
} = useScripts();

const activePanel = ref<PanelId>('projects');
const helpVisible = ref(false);
const wizardOpen = ref(false);
/** R20：脚本浮层目标项目名（null=浮层关） */
const scriptsFor = ref<string | null>(null);
/** Rec 4：q 退出在途任务确认弹窗（deploy/脚本在途才弹；ConfirmModal 模态闸期间全局键停用） */
const quitConfirmOpen = ref(false);

/** 在途任务名（deploy 项目 / 脚本 key）：确认弹窗的安全核对内容 */
const runningTaskLabel = computed<string>(() => {
  const tasks: string[] = [];
  if (deployRunning.value) tasks.push(`部署 ${deployProject.value ?? ''}`.trim());
  if (scriptRunning.value !== null) tasks.push(`脚本 ${scriptRunning.value}`);
  return tasks.join('、');
});
const quitConfirmMessage = computed(() => `退出将中断进行中的任务：${runningTaskLabel.value}，确认退出？`);

/** 状态栏上下文键位（T8）：浮层/向导打开时覆盖面板 hint，防显示过期键位 */
const statusHint = computed<string | undefined>(() => {
  if (wizardOpen.value) return OVERLAY_KEY_HINTS.wizard.keys;
  if (scriptsFor.value !== null) return OVERLAY_KEY_HINTS.scripts.keys;
  return undefined;
});

useKeymap({
  onPanel: (panel) => {
    activePanel.value = panel;
    helpVisible.value = false;
  },
  // q 干净退出（红线）：停全部隧道再退出（v0.1.0 cleanup 等价）。
  // Rec 4：deploy/脚本在途时不得静默中断——弹 ConfirmModal 确认后才退（弹窗期间模态闸停用全局键防连触）
  onQuit: () => {
    if (deployRunning.value || scriptRunning.value !== null) {
      quitConfirmOpen.value = true;
      return;
    }
    cleanupTunnels();
    exit();
  },
  onHelp: () => {
    helpVisible.value = !helpVisible.value;
  },
});

// 隧道自动启动（v0.1.0 onMounted autoStart 等价）；卸载清理兜底。脚本扫描随 R20 移至浮层打开时按项目扫
onMounted(() => {
  void autoStartTunnels();
});
onUnmounted(() => {
  cleanupTunnels();
});

// 面板激活即刷新（含首屏）；快速连刷的竞态由各 composable 的 seq 守卫收敛
watch(
  activePanel,
  (panel) => {
    if (panel === 'projects') refreshProjects();
    else if (panel === 'containers') void refreshContainers();
    else if (panel === 'status') void refreshHealth();
    else if (panel === 'tunnels') refreshTunnels(); // R25：会话内新增隧道切面板即可见
  },
  { immediate: true },
);

const ACTION_LABEL = { restart: '重启', stop: '停止', remove: '删除' } as const;

/** Containers 破坏性动作（面板 ConfirmModal 确认后才到达此处）：执行 → 日志 → 刷新列表 */
async function onContainerAction(action: 'restart' | 'stop' | 'remove', name: string): Promise<void> {
  info(`${ACTION_LABEL[action]}容器: ${name}`);
  try {
    // R18：删除带 force（确认弹窗文案「将停止并强制删除」——running 容器 rm 无 force 必败）
    const result = action === 'restart' ? await restart(name) : action === 'stop' ? await stop(name) : await remove(name, { force: true });
    if (result.code === 0) {
      success(`${ACTION_LABEL[action]}容器成功: ${name}`);
      await refreshContainers();
    } else {
      logError(`${ACTION_LABEL[action]}容器失败: ${name}（exit ${result.code}）`);
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logError(`${ACTION_LABEL[action]}容器失败: ${name}: ${reason}`);
  }
}

/** 日志跟随：useContainers.followLogs → core onLine → useLogs → Output 面板；跟随中再按 l = 停止跟随（polish #7） */
function onLogs(name: string): void {
  if (following.value !== undefined) stopFollowLogs();
  else void followLogs(name);
}

/** Projects d → 部署执行面（useDeployRun）并切到 Deploy 面板看步骤流（T6 接线） */
function onDeploy(name: string): void {
  activePanel.value = 'deploy';
  void startDeploy(name);
}

/** Projects r → 脚本浮层（R20 项目动作）：打开即扫该项目 deploy/（输出进 useLogs→Output 面板） */
function onScripts(name: string): void {
  scriptsFor.value = name;
  scanScripts(name);
}

/** 浮层内 R21 确认后的脚本执行（useScripts.run 消费输出/结果） */
function onScriptRun(script: DeployScript, args: string[]): void {
  void runScript(script, args);
}

/** 浮层内 f 重扫（同项目范围） */
function onScriptRefresh(): void {
  if (scriptsFor.value !== null) scanScripts(scriptsFor.value);
}

/** 创建向导落盘成功（WizardPanel 经 ConfirmModal 确认后）：日志 + 关闭时刷新列表 */
function onWizardCreated(result: CreateResult): void {
  success(`创建托管项目成功: ${result.config.name}（${result.dir}）`);
}

function onWizardClose(): void {
  wizardOpen.value = false;
  refreshProjects();
}

/** Rec 4：确认退出（y）——清理隧道后退出；取消（n）留会话续跑 */
function onQuitConfirm(): void {
  quitConfirmOpen.value = false;
  cleanupTunnels();
  exit();
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1">
    <!-- 头部：标题 + 六面板键位总览 -->
    <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
      <Text bold color="cyan">Deploy CLI</Text>
      <Text dimColor>1 Projects · 2 Containers · 3 Deploy · 4 Status · 5 Tunnels · 6 Output</Text>
    </Box>

    <!-- 主面板区：六面板全部实装（T7 隧道/脚本迁移收尾）；创建向导（n）打开时独占主区 -->
    <Box :flexDirection="'column'" :flexGrow="1" :paddingX="1">
      <WizardPanel v-if="wizardOpen" @created="onWizardCreated" @close="onWizardClose" />
      <!-- R20：脚本浮层（Projects r 项目动作）——挂模态闸，Esc 关闭 -->
      <ScriptsPanel
        v-else-if="scriptsFor !== null"
        :project="scriptsFor"
        :rows="scriptRows"
        :running="scriptRunning"
        @run="onScriptRun"
        @refresh="onScriptRefresh"
        @close="scriptsFor = null"
      />
      <!-- 帮助浮层（? 开关）：快捷键表=全局 + 六面板 + 浮层/弹窗三段（T8 与实际键位逐一核对，同源 useKeymap 常量）；独占主区防 80x24 溢出 -->
      <Box v-else-if="helpVisible" :flexDirection="'column'" :borderStyle="'round'" :borderColor="'yellow'" :padding="1">
        <Text bold color="yellow">快捷键帮助</Text>
        <Text>全局: 1-6 切换面板 · q 退出（停全部隧道） · ? 打开/关闭帮助</Text>
        <Text v-for="(id, i) in PANEL_IDS" :key="id">{{ i + 1 }} {{ PANEL_TITLES[id] }}: {{ PANEL_KEY_HINTS[id] }}</Text>
        <Text v-for="item in Object.values(OVERLAY_KEY_HINTS)" :key="item.label">{{ item.label }}: {{ item.keys }}</Text>
      </Box>
      <ProjectsPanel
        v-else-if="activePanel === 'projects'"
        :rows="projectRows"
        :error="projectError"
        @deploy="onDeploy"
        @scripts="onScripts"
        @create="wizardOpen = true"
        @refresh="refreshProjects"
      />
      <ContainersPanel
        v-else-if="activePanel === 'containers'"
        :rows="containerRows"
        :error="containerError"
        :following="following"
        @logs="onLogs"
        @restart="(name) => onContainerAction('restart', name)"
        @stop="(name) => onContainerAction('stop', name)"
        @remove="(name) => onContainerAction('remove', name)"
        @refresh="refreshContainers"
      />
      <!-- 面板 3 Deploy：T6 流水线视图（R20：脚本=Projects 动作浮层，不在此复合） -->
      <DeployPanel
        v-else-if="activePanel === 'deploy'"
        :project-name="deployProject"
        :steps="deploySteps"
        :lines="deployLines"
        :running="deployRunning"
        :done="deployDone"
        :failed-step="deployFailedStep"
      />
      <StatusPanel v-else-if="activePanel === 'status'" :rows="healthRows" :error="healthError" @refresh="refreshHealth" />
      <TunnelsPanel
        v-else-if="activePanel === 'tunnels'"
        :rows="tunnelRows"
        @start="startTunnel"
        @stop="stopTunnel"
        @start-all="startAllTunnels"
      />
      <OutputPanel v-else-if="activePanel === 'output'" :logs="logs" />
    </Box>

    <!-- 底部状态栏 -->
    <StatusBar :active-panel="activePanel" :help-visible="helpVisible" :hint="statusHint" />

    <!-- Rec 4：q 退出在途任务确认（absolute 出列布局，R23 同款；模态闸期间全局键停用） -->
    <ConfirmModal
      :visible="quitConfirmOpen"
      :message="quitConfirmMessage"
      @confirm="onQuitConfirm"
      @cancel="quitConfirmOpen = false"
    />
  </Box>
</template>
