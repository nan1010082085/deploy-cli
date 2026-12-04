<script setup lang="ts">
import { ref, watch } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import { useListWindow } from '../composables/useListWindow';
import type { ProjectRowVm } from '../composables/useProjects';

/**
 * Projects 面板（spec 6.4）：项目列表 NAME/PATH/TYPE/ERROR + 动作事件出口。
 * 只吃 ViewModel（rows）；动作经 emit 交 App 接线（部署等 T6 接线）。
 */
const props = defineProps<{
  rows: readonly ProjectRowVm[];
  /** 注册表级错误（加载失败单行降级展示） */
  error?: string;
}>();

const emit = defineEmits<{
  /** 项目动作出口：部署（T6 接线执行面） */
  deploy: [name: string];
  /** 项目动作出口：脚本浮层（R20：spec §6.5 脚本执行并入项目动作） */
  scripts: [name: string];
  /** 创建向导入口（spec 6.4；T6） */
  create: [];
  refresh: [];
}>();

const sel = ref(0);
// R23：长列表滚动视口（行恒 ≤ 容量，选中恒可见）
const { win, visible, hint } = useListWindow(() => props.rows, sel);
watch(
  () => props.rows.length,
  () => {
    sel.value = Math.min(sel.value, Math.max(0, props.rows.length - 1));
  },
);

useInput((event) => {
  const name = keyName(event);
  if (name === 'n') emit('create'); // 空列表也能新建
  if (props.rows.length === 0) return;
  if (name === 'j' || name === 'down') sel.value = Math.min(sel.value + 1, props.rows.length - 1);
  else if (name === 'k' || name === 'up') sel.value = Math.max(sel.value - 1, 0);
  else if (name === 'd') emit('deploy', props.rows[sel.value]!.name);
  else if (name === 'r') emit('scripts', props.rows[sel.value]!.name); // R20 项目动作：脚本浮层
  else if (name === 'f') emit('refresh');
});
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">1. Projects 项目</Text>

    <Box :flexDirection="'row'">
      <Box :width="2"><Text> </Text></Box>
      <Box :width="18"><Text bold>NAME</Text></Box>
      <Box :width="30"><Text bold>PATH</Text></Box>
      <Box :width="8"><Text bold>TYPE</Text></Box>
      <Box :flexGrow="1"><Text bold>ERROR</Text></Box>
    </Box>

    <Text v-if="props.error !== undefined" color="red">加载失败: {{ props.error }}</Text>
    <Text v-else-if="props.rows.length === 0" dimColor>（暂无项目）</Text>
    <Box v-for="(row, i) in visible" :key="row.name" :flexDirection="'row'">
      <Box :width="2"><Text :color="win.start + i === sel ? 'cyan' : undefined">{{ win.start + i === sel ? '>' : ' ' }}</Text></Box>
      <Box :width="18"><Text wrap="truncate" :bold="win.start + i === sel">{{ row.name }}</Text></Box>
      <Box :width="30"><Text wrap="truncate">{{ row.path }}</Text></Box>
      <Box :width="8"><Text wrap="truncate">{{ row.type }}</Text></Box>
      <Box :flexGrow="1"><Text wrap="truncate" color="red">{{ row.error ?? '' }}</Text></Box>
    </Box>
    <Text v-if="hint !== undefined" dimColor>{{ hint }}</Text>

    <Text dimColor>{{ PANEL_KEY_HINTS.projects }}</Text>
  </Box>
</template>
