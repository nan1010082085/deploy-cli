<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Box, Text, useApp } from '@vue-tui/runtime';
import ContainersPanel from './components/ContainersPanel.vue';
import OutputPanel from './components/OutputPanel.vue';
import ProjectsPanel from './components/ProjectsPanel.vue';
import StatusPanel from './components/StatusPanel.vue';
import StatusBar from './components/StatusBar.vue';
import { useContainers } from './composables/useContainers';
import { useHealth } from './composables/useHealth';
import { PANEL_IDS, PANEL_TITLES, useKeymap, type PanelId } from './composables/useKeymap';
import { useLogs } from './composables/useLogs';
import { useProjects } from './composables/useProjects';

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

const activePanel = ref<PanelId>('projects');
const helpVisible = ref(false);

useKeymap({
  onPanel: (panel) => {
    activePanel.value = panel;
    helpVisible.value = false;
  },
  onQuit: () => exit(),
  onHelp: () => {
    helpVisible.value = !helpVisible.value;
  },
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

const panelTitle = computed(() => `${PANEL_IDS.indexOf(activePanel.value) + 1}. ${PANEL_TITLES[activePanel.value]}`);
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1">
    <!-- 头部：标题 + 六面板键位总览 -->
    <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
      <Text bold color="cyan">Deploy CLI</Text>
      <Text dimColor>1 Projects · 2 Containers · 3 Deploy · 4 Status · 5 Tunnels · 6 Output</Text>
    </Box>

    <!-- 主面板区：1/2/4/6 实装，3 Deploy（T6）/5 Tunnels（T7）骨架占位 -->
    <Box :flexDirection="'column'" :flexGrow="1" :paddingX="1">
      <!-- 项目动作出口（deploy）先挂 emit，T6 接线 -->
      <ProjectsPanel
        v-if="activePanel === 'projects'"
        :rows="projectRows"
        :error="projectError"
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
      <StatusPanel v-else-if="activePanel === 'status'" :rows="healthRows" :error="healthError" @refresh="refreshHealth" />
      <OutputPanel v-else-if="activePanel === 'output'" :logs="logs" />
      <Box v-else :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :padding="1">
        <Text bold color="cyan">{{ panelTitle }}</Text>
        <Text dimColor>（骨架占位：面板内容随 M2 后续任务实现）</Text>
      </Box>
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
