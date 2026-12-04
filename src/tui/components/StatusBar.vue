<script setup lang="ts">
import { Box, Text } from '@vue-tui/runtime';
import { PANEL_KEY_HINTS, PANEL_TITLES, type PanelId } from '../composables/useKeymap';

/**
 * 底部状态栏（T8 完善）：全局键常驻 + 当前上下文动作键（面板/浮层/向导 hint 同源 PANEL_KEY_HINTS/OVERLAY_KEY_HINTS）。
 * hint 缺省随 activePanel；浮层/向导打开时由 App 传入覆盖（防显示过期键位）。
 */
const props = defineProps<{ activePanel: PanelId; helpVisible?: boolean; hint?: string }>();
</script>

<template>
  <Box :paddingX="1" :flexDirection="'column'" :flexShrink="0">
    <Box :flexDirection="'row'" :justifyContent="'space-between'">
      <Text bold color="cyan">{{ PANEL_TITLES[props.activePanel] }}</Text>
      <Text dimColor>{{ props.helpVisible ? '[?] 关闭帮助' : '[?] 帮助' }} │ 1-6 切换面板 · q 退出</Text>
    </Box>
    <Text dimColor>{{ props.hint ?? PANEL_KEY_HINTS[props.activePanel] }}</Text>
  </Box>
</template>
