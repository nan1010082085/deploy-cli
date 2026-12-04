<script setup lang="ts">
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, useModalGate } from '../composables/useKeymap';

/**
 * 破坏性动作二次确认弹窗（spec §6.3：down/rm/restart 等 TUI 需确认）。
 * 只吃 ViewModel（visible/message），动作由父组件在 confirm 事件后执行。
 * 键位：y/enter 确认、n/escape 取消；不可见时不响应。
 * R17：visible 期间挂模态闸——全局键 1-6/q/? 一并停用（弹窗独占输入）。
 */
const props = defineProps<{ visible: boolean; message: string }>();
const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

useModalGate(() => props.visible);

useInput((event) => {
  if (!props.visible) return;
  const name = keyName(event);
  if (name === 'y' || name === 'enter') emit('confirm');
  else if (name === 'n' || name === 'escape') emit('cancel');
}, { isActive: () => props.visible });
</script>

<template>
  <Box
    v-if="props.visible"
    :flexDirection="'column'"
    :borderStyle="'round'"
    :borderColor="'yellow'"
    :padding="1"
    :marginX="1"
  >
    <Text bold color="yellow">⚠ 确认操作</Text>
    <Text>{{ props.message }}</Text>
    <Text dimColor>[y] 确认 / [n] 取消</Text>
  </Box>
</template>
