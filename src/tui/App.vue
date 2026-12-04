<script setup lang="ts">
import { computed, ref } from 'vue';
import { Box, Text, useApp } from '@vue-tui/runtime';
import OutputPanel from './components/OutputPanel.vue';
import StatusBar from './components/StatusBar.vue';
import { useLogs } from './composables/useLogs';
import { PANEL_IDS, PANEL_TITLES, useKeymap, type PanelId } from './composables/useKeymap';

const { exit } = useApp();
const { logs } = useLogs();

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

const panelTitle = computed(() => `${PANEL_IDS.indexOf(activePanel.value) + 1}. ${PANEL_TITLES[activePanel.value]}`);
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1">
    <!-- 头部：标题 + 六面板键位总览 -->
    <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
      <Text bold color="cyan">Deploy CLI</Text>
      <Text dimColor>1 Projects · 2 Containers · 3 Deploy · 4 Status · 5 Tunnels · 6 Output</Text>
    </Box>

    <!-- 主面板区：1-5 骨架占位（内容随 M2 后续任务实现），6=全局日志 -->
    <Box :flexDirection="'column'" :flexGrow="1" :paddingX="1">
      <OutputPanel v-if="activePanel === 'output'" :logs="logs" />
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
