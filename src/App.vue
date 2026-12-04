<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { Box, Text, useInput, useApp } from '@vue-tui/runtime';
import TunnelPanel from './components/TunnelPanel.vue';
import DeployPanel from './components/DeployPanel.vue';
import OutputPanel from './components/OutputPanel.vue';
import StatusBar from './components/StatusBar.vue';
import ConfigPanel from './components/ConfigPanel.vue';
import InputModal from './components/InputModal.vue';
import { useTunnels } from './composables/useTunnels';
import { useDeploy } from './composables/useDeploy';
import { loadConfig, saveConfig } from './lib/config';
import type { LogEntry, DeployScript } from './types';

const { exit } = useApp();
const config = loadConfig();
const logs = ref<LogEntry[]>([]);

const { tunnels, start, stop, startAll, autoStart, cleanup } = useTunnels(config, logs);
const { scripts, running, scan, run } = useDeploy(config, logs);

const activePanel = ref<'tunnels' | 'deploy' | 'output'>('tunnels');
const showConfig = ref(false);

// 脚本传参弹窗
const paramModal = ref<{ script: DeployScript } | null>(null);
const paramInput = ref('');

function log(level: LogEntry['level'], message: string) {
  logs.value.push({
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    level,
    message,
  });
}

useInput((event) => {
  // R16 热修（@vue-tui 0.3.0 事件模型适配）：可打印字符以 type:'text' 到达，命名键才是 type:'key'（原写法只认 key 事件致字符热键全失效）。
  // 归一 name=字符键名（仅单字符，多字符文本/粘贴不触发热键，语义同旧 paste 过滤）、char=可插入文本（弹窗输入）。
  const name = event.type === 'text' ? (event.text.length === 1 ? event.text : undefined) : event.type === 'key' ? event.key.name : undefined;
  const char = event.type === 'text' ? event.text : event.type === 'key' ? event.key.character : undefined;

  // 配置面板打开时，全局快捷键只处理关闭
  if (showConfig.value) {
    if (name === 'escape') {
      showConfig.value = false;
      saveConfig(config);
      log('info', '配置已保存');
      scan();
    }
    return;
  }

  // 传参弹窗打开时
  if (paramModal.value) {
    if (name === 'escape') {
      paramModal.value = null;
      return;
    }
    if (name === 'enter') {
      const script = paramModal.value.script;
      const args = paramInput.value.trim().split(/\s+/).filter(Boolean);
      paramModal.value = null;
      paramInput.value = '';
      run(script, args);
      return;
    }
    if (name === 'backspace') {
      paramInput.value = paramInput.value.slice(0, -1);
      return;
    }
    if (char) {
      paramInput.value += char;
    }
    return;
  }

  // 正常快捷键
  if (name === 'tab') {
    const panels = ['tunnels', 'deploy', 'output'] as const;
    const idx = panels.indexOf(activePanel.value);
    activePanel.value = panels[(idx + 1) % panels.length];
    return;
  }
  if (name === '1') { activePanel.value = 'tunnels'; return; }
  if (name === '2') { activePanel.value = 'deploy'; return; }
  if (name === '3') { activePanel.value = 'output'; return; }
  if (name === 'n') { showConfig.value = true; return; }
  if (name === 'r') { scan(); log('info', '已重新扫描'); return; }
  if (name === 'q' || name === 'escape') {
    cleanup();
    exit();
    return;
  }
});

onMounted(async () => {
  log('info', 'Deploy CLI 已启动');
  log('info', `配置: ${config.servers.length} 服务器, ${config.tunnels.length} 隧道, ${config.projects.length} 项目`);
  log('info', '按 [n] 添加配置, [r] 重新扫描, [p] 传参执行');
  scan();
  await autoStart();
});

onUnmounted(() => {
  cleanup();
});

function handleRun(script: DeployScript, _args: string[]) {
  // 直接执行（Enter）
  run(script, []);
}

function handleRunWithParams(script: DeployScript) {
  paramModal.value = { script };
  paramInput.value = '';
}

function handleConfigChanged() {
  saveConfig(config);
  log('info', '配置已更新');
  scan();
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1">
    <!-- 标题栏 -->
    <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
      <Text bold color="cyan">Deploy CLI</Text>
      <Text dimColor>{{ config.servers.length }} servers · {{ config.projects.length }} projects · [n]ew [r]escan</Text>
    </Box>

    <!-- 主区域：左面板 + 右输出 -->
    <Box :flexDirection="'row'" :flexGrow="1" :gap="1">
      <!-- 左列：隧道 + 部署 -->
      <Box :flexDirection="'column'" :flexGrow="1" :gap="1">
        <TunnelPanel
          :tunnels="tunnels"
          :is-active="activePanel === 'tunnels' && !showConfig && !paramModal"
          @start="start"
          @stop="stop"
          @start-all="startAll"
        />
        <DeployPanel
          :scripts="scripts"
          :is-active="activePanel === 'deploy' && !showConfig && !paramModal"
          :running="running"
          @run="handleRun"
          @run-with-params="handleRunWithParams"
        />
      </Box>

      <!-- 右列：日志输出 -->
      <OutputPanel
        :logs="logs"
        :is-active="activePanel === 'output' && !showConfig && !paramModal"
      />
    </Box>

    <!-- 底部状态栏 -->
    <StatusBar
      :tunnel-count="tunnels.filter(t => t.status === 'running').length"
      :focus="activePanel"
      :running-deploy="running"
    />

    <!-- 配置面板 -->
    <ConfigPanel
      :config="config"
      :is-active="showConfig"
      :visible="showConfig"
      @config-changed="handleConfigChanged"
    />

    <!-- 传参弹窗 -->
    <Box
      v-if="paramModal"
      :flexDirection="'column'"
      :borderStyle="'round'"
      :borderColor="'cyan'"
      :padding="1"
      :width="60"
      :position="'absolute'"
      :top="3"
      :left="3"
    >
      <Text bold color="cyan">执行: {{ paramModal.script.project }}/{{ paramModal.script.name }}</Text>
      <Box :flexDirection="'row'" :marginTop="1" :gap="1">
        <Text dimColor>参数:</Text>
        <Text bold color="cyan">{{ paramInput }}_</Text>
      </Box>
      <Box :flexDirection="'row'" :marginTop="1">
        <Text dimColor>[Enter] 执行 [Esc] 取消</Text>
      </Box>
    </Box>
  </Box>
</template>
