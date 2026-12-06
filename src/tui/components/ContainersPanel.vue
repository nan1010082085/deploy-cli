<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import { useListWindow } from '../composables/useListWindow';
import ConfirmModal from './ConfirmModal.vue';
import type { ContainerRowVm } from '../composables/useContainers';

/**
 * Containers 面板（spec 6.4）：容器列表 NAME/IMAGE/STATE/PORTS + 日志跟随 + 破坏性动作。
 * 只吃 ViewModel（rows）；restart/stop/remove 一律经 ConfirmModal 二次确认后才 emit（spec §6.3）。
 */
const props = defineProps<{
  rows: readonly ContainerRowVm[];
  /** 列表加载错误（单行降级展示） */
  error?: string;
  /** 当前日志跟随中的容器名 */
  following?: string;
}>();

const emit = defineEmits<{
  /** 日志跟随（只读，不需确认）：App 接 useContainers.followLogs → useLogs → Output 面板 */
  logs: [name: string];
  /** 破坏性动作（确认后才发出） */
  restart: [name: string];
  stop: [name: string];
  remove: [name: string];
  refresh: [];
}>();

/** 确认文案（R18：删除=停止并强制删除，文案与语义一致） */
const CONFIRM_MESSAGE = {
  restart: (name: string) => `确认重启容器 ${name}？`,
  stop: (name: string) => `确认停止容器 ${name}？`,
  remove: (name: string) => `将停止并强制删除容器 ${name}？`,
} as const;
type PendingAction = keyof typeof CONFIRM_MESSAGE;

const sel = ref(0);
const pending = ref<{ action: PendingAction; name: string } | null>(null);
// R23：长列表滚动视口（行恒 ≤ 容量，选中恒可见；行模板用 win.start + i 定位选中）
const { win, visible, hint } = useListWindow(() => props.rows, sel);
const confirmMessage = computed(() =>
  pending.value === null ? '' : CONFIRM_MESSAGE[pending.value.action](pending.value.name),
);

watch(
  () => props.rows.length,
  () => {
    sel.value = Math.min(sel.value, Math.max(0, props.rows.length - 1));
  },
);

// 确认弹窗挂起期间面板键位全部停用（弹窗独占 y/n/enter/escape），选中不得漂移
useInput((event) => {
  if (pending.value !== null) return;
  const name = keyName(event);
  if (props.rows.length === 0) return;
  if (name === 'j' || name === 'down') sel.value = Math.min(sel.value + 1, props.rows.length - 1);
  else if (name === 'k' || name === 'up') sel.value = Math.max(sel.value - 1, 0);
  else if (name === 'l') emit('logs', props.rows[sel.value]!.name);
  else if (name === 'r') pending.value = { action: 'restart', name: props.rows[sel.value]!.name };
  else if (name === 's') pending.value = { action: 'stop', name: props.rows[sel.value]!.name };
  else if (name === 'x') pending.value = { action: 'remove', name: props.rows[sel.value]!.name };
  else if (name === 'f') emit('refresh');
}, { isActive: () => pending.value === null });

function onConfirm(): void {
  const p = pending.value;
  pending.value = null;
  if (p === null) return;
  if (p.action === 'restart') emit('restart', p.name);
  else if (p.action === 'stop') emit('stop', p.name);
  else emit('remove', p.name);
}
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">2. Containers 容器</Text>

    <Box :flexDirection="'row'">
      <Box :width="2"><Text> </Text></Box>
      <Box :width="20"><Text bold>NAME</Text></Box>
      <Box :width="24"><Text bold>IMAGE</Text></Box>
      <Box :width="10"><Text bold>STATE</Text></Box>
      <Box :flexGrow="1"><Text bold>PORTS</Text></Box>
    </Box>

    <Text v-if="props.error !== undefined" color="red">加载失败: {{ props.error }}</Text>
    <Text v-else-if="props.rows.length === 0" dimColor>（暂无容器）</Text>
    <Box v-for="(row, i) in visible" :key="row.id" :flexDirection="'row'">
      <Box :width="2"><Text :color="win.start + i === sel ? 'cyan' : undefined">{{ win.start + i === sel ? '>' : ' ' }}</Text></Box>
      <Box :width="20"><Text wrap="truncate" :bold="win.start + i === sel">{{ row.name }}</Text></Box>
      <Box :width="24"><Text wrap="truncate">{{ row.image }}</Text></Box>
      <Box :width="10">
        <Text wrap="truncate" :color="row.state === 'running' ? 'green' : 'yellow'">{{ row.state }}</Text>
      </Box>
      <Box :flexGrow="1"><Text wrap="truncate" dimColor>{{ row.ports }}</Text></Box>
    </Box>
    <Text v-if="hint !== undefined" dimColor>{{ hint }}</Text>

    <Text v-if="props.following !== undefined" color="green">日志跟随中: {{ props.following }}（再按 l 停止）</Text>
    <Text dimColor>{{ PANEL_KEY_HINTS.containers }}</Text>

    <ConfirmModal :visible="pending !== null" :message="confirmMessage" @confirm="onConfirm" @cancel="pending = null" />
  </Box>
</template>
