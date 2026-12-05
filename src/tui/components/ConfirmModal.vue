<script setup lang="ts">
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, useModalGate } from '../composables/useKeymap';

/**
 * 破坏性动作二次确认弹窗（spec §6.3：down/rm/restart 等 TUI 需确认）。
 * 只吃 ViewModel（visible/message），动作由父组件在 confirm 事件后执行。
 * 键位：y/enter 确认、n/escape 取消；不可见时不响应。
 * R17：visible 期间挂模态闸——全局键 1-6/q/? 一并停用（弹窗独占输入）。
 * R23（M2-T8 评审修复）：position absolute 出列布局（旧 UI InputModal 同款先例）——
 * 列表长时不与行争高，弹窗三行内容（目标全名/[y]/[n]）恒渲染不被挤压；
 * backgroundColor 铺满弹窗矩形防下层行透字，文案显式着色（黄/白）双主题可读。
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
    :width="68"
    :position="'absolute'"
    :top="3"
    :left="4"
    backgroundColor="black"
  >
    <Text bold color="yellow">⚠ 确认操作</Text>
    <!-- M3 递延 #5：message 是安全核对内容（超长容器名等），wrap="hard" 折行承载全名——不许静默截断丢字 -->
    <Text color="white" wrap="hard">{{ props.message }}</Text>
    <Text color="white" dimColor>[y] 确认 / [n] 取消</Text>
  </Box>
</template>
