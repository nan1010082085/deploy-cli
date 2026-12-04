<script setup lang="ts">
import { Box, Text } from '@vue-tui/runtime';
import { PANEL_TITLES, type PanelId } from '../composables/useKeymap';

const props = defineProps<{ activePanel: PanelId; helpVisible?: boolean }>();
</script>

<template>
  <Box :paddingX="1" :flexDirection="'row'" :justifyContent="'space-between'" :flexShrink="0">
    <Text bold color="cyan">{{ PANEL_TITLES[props.activePanel] }}</Text>
    <Text dimColor>{{ props.helpVisible ? '[?] 关闭帮助' : '[?] 帮助' }} │ 1-6 切换面板 · q 退出</Text>
  </Box>
</template>
