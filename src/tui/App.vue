<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { Box, Text, useApp } from '@vue-tui/runtime';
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
import { PANEL_IDS, PANEL_TITLES, useKeymap, type PanelId } from './composables/useKeymap';
import { useLogs } from './composables/useLogs';
import { useProjects } from './composables/useProjects';
import { useScripts } from './composables/useScripts';
import { useTunnels } from './composables/useTunnels';
import type { CreateResult } from './composables/useWizard';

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

useKeymap({
  onPanel: (panel) => {
    activePanel.value = panel;
    helpVisible.value = false;
  },
  // q 干净退出（红线）：停全部隧道再退出（v0.1.0 cleanup 等价）
  onQuit: () => {
    cleanupTunnels();
    exit();
  },
  onHelp: () => {
    helpVisible.value = !helpVisible.value;
  },
});

// 启动即扫描脚本 + 隧道自动启动（v0.1.0 onMounted scan/autoStart 等价）；卸载清理兜底
onMounted(() => {
  scanScripts();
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

/** 日志跟随：useContainers.followLogs → core onLine → useLogs → Output 面板 */
function onLogs(name: string): void {
  void followLogs(name);
}

/** Projects d → 部署执行面（useDeployRun）并切到 Deploy 面板看步骤流（T6 接线） */
function onDeploy(name: string): void {
  activePanel.value = 'deploy';
  void startDeploy(name);
}

/** 创建向导落盘成功（WizardPanel 经 ConfirmModal 确认后）：日志 + 关闭时刷新列表 */
function onWizardCreated(result: CreateResult): void {
  success(`创建托管项目成功: ${result.config.name}（${result.dir}）`);
}

function onWizardClose(): void {
  wizardOpen.value = false;
  refreshProjects();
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
      <ProjectsPanel
        v-else-if="activePanel === 'projects'"
        :rows="projectRows"
        :error="projectError"
        @deploy="onDeploy"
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
      <!-- 面板 3 Deploy：流水线（T6）+ 脚本区（T7，v0.1.0 DeployPanel 语义）复合；
           gap=0 + 脚本区单行空态：80x24 终端部署进行时 21 行恰好放下（部署框 15 + 脚本框 6） -->
      <Box v-else-if="activePanel === 'deploy'" :flexDirection="'column'" :flexGrow="1" :gap="0">
        <DeployPanel
          :project-name="deployProject"
          :steps="deploySteps"
          :lines="deployLines"
          :running="deployRunning"
          :done="deployDone"
          :failed-step="deployFailedStep"
        />
        <ScriptsPanel :rows="scriptRows" :running="scriptRunning" @run="runScript" @refresh="scanScripts" />
      </Box>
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

    <!-- 帮助浮层（? 开关） -->
    <Box v-if="helpVisible" :flexDirection="'column'" :borderStyle="'round'" :borderColor="'yellow'" :padding="1" :marginX="1">
      <Text bold color="yellow">快捷键帮助</Text>
      <Text v-for="(id, i) in PANEL_IDS" :key="id">{{ i + 1 }} {{ PANEL_TITLES[id] }}</Text>
      <Text>? 打开/关闭帮助 │ q 退出</Text>
    </Box>

    <!-- 底部状态栏 -->
    <StatusBar :active-panel="activePanel" :help-visible="helpVisible" />
  </Box>
</template>
