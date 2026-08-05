<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { Box, Text, useInput, useApp } from '@vue-tui/runtime';
import TunnelPanel from './components/TunnelPanel.vue';
import DeployPanel from './components/DeployPanel.vue';
import OutputPanel from './components/OutputPanel.vue';
import StatusBar from './components/StatusBar.vue';
import { useTunnels } from './composables/useTunnels';
import { useDeploy } from './composables/useDeploy';
import { loadConfig } from './lib/config';
import type { LogEntry, DeployScript } from './types';

const { exit } = useApp();
const config = loadConfig();
const logs = ref<LogEntry[]>([]);

const { tunnels, start, stop, startAll, autoStart, cleanup } = useTunnels(config, logs);
const { scripts, running, scan, run } = useDeploy(config, logs);

const activePanel = ref<'tunnels' | 'deploy' | 'output'>('tunnels');

function log(level: LogEntry['level'], message: string) {
  logs.value.push({
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    level,
    message,
  });
}

useInput((event) => {
  if (event.type !== 'key') return;
  const name = event.key.name;
  if (name === 'tab') {
    const panels = ['tunnels', 'deploy', 'output'] as const;
    const idx = panels.indexOf(activePanel.value);
    activePanel.value = panels[(idx + 1) % panels.length];
    return;
  }
  if (name === '1') { activePanel.value = 'tunnels'; return; }
  if (name === '2') { activePanel.value = 'deploy'; return; }
  if (name === '3') { activePanel.value = 'output'; return; }
  if (name === 'q' || name === 'escape') {
    cleanup();
    exit();
    return;
  }
});

onMounted(async () => {
  log('info', 'Deploy CLI 已启动');
  log('info', `配置: ${config.servers.length} 服务器, ${config.tunnels.length} 隧道, ${config.projects.length} 项目`);
  scan();
  await autoStart();
});

onUnmounted(() => {
  cleanup();
});

function handleRun(script: DeployScript, args: string[]) {
  run(script, args);
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1">
    <!-- 标题栏 -->
    <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
      <Text bold color="cyan">Deploy CLI</Text>
      <Text dimColor>{{ config.servers.length }} servers · {{ config.projects.length }} projects</Text>
    </Box>

    <!-- 主区域：左面板 + 右输出 -->
    <Box :flexDirection="'row'" :flexGrow="1" :gap="1">
      <!-- 左列：隧道 + 部署 -->
      <Box :flexDirection="'column'" :flexGrow="1" :gap="1">
        <TunnelPanel
          :tunnels="tunnels"
          :is-active="activePanel === 'tunnels'"
          @start="start"
          @stop="stop"
          @start-all="startAll"
        />
        <DeployPanel
          :scripts="scripts"
          :is-active="activePanel === 'deploy'"
          :running="running"
          @run="handleRun"
        />
      </Box>

      <!-- 右列：日志输出 -->
      <OutputPanel
        :logs="logs"
        :is-active="activePanel === 'output'"
      />
    </Box>

    <!-- 底部状态栏 -->
    <StatusBar
      :tunnel-count="tunnels.filter(t => t.status === 'running').length"
      :focus="activePanel"
      :running-deploy="running"
    />
  </Box>
</template>
