<script setup lang="ts">
import { ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import { useListWindow } from '../composables/useListWindow';
import ConfirmModal from './ConfirmModal.vue';
import type { TunnelState } from '../../types';

/**
 * Tunnels 面板（spec 6.4 面板 5）：旧 v0.1.0 TunnelPanel 迁移——j/k/s/x/a 语义保留。
 * R21 确认闸分流：start 类（s/a）直接执行（非破坏）；x 停止=中断在用连接，走 ConfirmModal。
 * 只吃 ViewModel（rows）；动作经 emit 交 App 接线（useTunnels）。
 */
const props = defineProps<{ rows: readonly TunnelState[] }>();

const emit = defineEmits<{
  /** 启动选中隧道 / 全部启动（R21：start 类直接执行） */
  start: [name: string];
  /** 停止选中隧道（确认后才发出） */
  stop: [name: string];
  startAll: [];
}>();

const sel = ref(0);
/** 确认挂起（R21：x 停止=中断在用连接）；挂起期间面板键位全部停用 */
const pendingStop = ref<string | null>(null);
// R23：长列表滚动视口（行恒 ≤ 容量，选中恒可见）
const { win, visible, hint } = useListWindow(() => props.rows, sel);

watch(
  () => props.rows.length,
  () => {
    sel.value = Math.min(sel.value, Math.max(0, props.rows.length - 1));
  },
);

useInput((event) => {
  if (pendingStop.value !== null) return; // 确认弹窗独占输入，选中不得漂移
  const name = keyName(event);
  if (name === 'a') emit('startAll'); // 空列表同样发出（接收方自会空转）
  if (props.rows.length === 0) return;
  if (name === 'j' || name === 'down') sel.value = Math.min(sel.value + 1, props.rows.length - 1);
  else if (name === 'k' || name === 'up') sel.value = Math.max(sel.value - 1, 0);
  else if (name === 's') emit('start', props.rows[sel.value]!.name);
  else if (name === 'x') pendingStop.value = props.rows[sel.value]!.name;
}, { isActive: () => pendingStop.value === null });

function onStopConfirm(): void {
  const name = pendingStop.value;
  pendingStop.value = null;
  if (name !== null) emit('stop', name);
}

const STATUS_MARK: Record<TunnelState['status'], string> = {
  running: '●',
  error: '✗',
  stopped: '○',
};

const STATUS_COLOR: Record<TunnelState['status'], 'green' | 'red' | 'gray'> = {
  running: 'green',
  error: 'red',
  stopped: 'gray',
};
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">5. Tunnels 隧道</Text>

    <Text v-if="props.rows.length === 0" dimColor>（暂无隧道配置）</Text>
    <Text v-if="props.rows.length === 0" dimColor>编辑 ~/.deploy-cli/config.json 添加</Text>

    <Box v-for="(t, i) in visible" :key="t.name" :flexDirection="'row'" :flexShrink="0">
      <Box :width="2"><Text :color="win.start + i === sel ? 'cyan' : undefined">{{ win.start + i === sel ? '>' : ' ' }}</Text></Box>
      <Box :width="2"><Text :color="STATUS_COLOR[t.status]">{{ STATUS_MARK[t.status] }}</Text></Box>
      <Box :width="24"><Text wrap="truncate" :bold="win.start + i === sel" :color="win.start + i === sel ? 'cyan' : undefined">{{ t.name }}</Text></Box>
      <Box :flexShrink="0"><Text dimColor>:{{ t.localPort }} -> {{ t.remoteHost }}:{{ t.remotePort }}</Text></Box>
      <Box :flexShrink="0"><Text v-if="t.autoStart" dimColor> (auto)</Text></Box>
      <Box :flexGrow="1"><Text v-if="t.message" color="red" wrap="truncate"> {{ t.message }}</Text></Box>
    </Box>
    <Text v-if="hint !== undefined" dimColor>{{ hint }}</Text>

    <Text dimColor>{{ PANEL_KEY_HINTS.tunnels }}</Text>

    <ConfirmModal
      :visible="pendingStop !== null"
      :message="`确认停止隧道 ${pendingStop ?? ''}？将中断在用连接`"
      @confirm="onStopConfirm"
      @cancel="pendingStop = null"
    />
  </Box>
</template>
