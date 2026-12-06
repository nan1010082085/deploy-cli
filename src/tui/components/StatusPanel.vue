<script setup lang="ts">
import { computed, type ComputedRef } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, PANEL_KEY_HINTS } from '../composables/useKeymap';
import { useListWindow } from '../composables/useListWindow';
import type { HealthRowVm } from '../composables/useHealth';

/**
 * Status 面板（spec 6.4）：项目健康聚合 CONTAINERS/HTTP/NGINX（口径同 CLI status 表格）。
 * 只吃 ViewModel（rows）；单行错误降级展示（检查失败/配置不可用行 + 继续，M2-T2 #10 的 UI 面）。
 * M3 递延 #4：只读列表接入 useListWindow 窗口化（防无界行挤爆 80x24 布局）——键位面不动：
 * 本面板无 j/k 选中语义，窗口固定头部（sel=0），截断提示只报行数不引 j/k。
 * 窗口容量按渲染行计（polish #5）：error 降级行 = 行 + 降级详情行共 2 渲染行，多项目同错不溢出 80x24。
 */
const props = defineProps<{
  rows: readonly HealthRowVm[];
  /** 注册表级错误（加载失败单行降级展示） */
  error?: string;
}>();

const emit = defineEmits<{
  refresh: [];
}>();

useInput((event) => {
  if (keyName(event) === 'f') emit('refresh');
});

/** 渲染行单元（窗口计数口径）：普通行 1 单元；error 降级行 2 单元（行 + 降级详情行） */
type StatusLine = { key: string; row: HealthRowVm; detail: boolean };

const lines: ComputedRef<StatusLine[]> = computed(() =>
  props.rows.flatMap((row) =>
    row.error !== undefined
      ? [
          { key: row.name, row, detail: false },
          { key: `${row.name}:err`, row, detail: true },
        ]
      : [{ key: row.name, row, detail: false }],
  ),
);
const { visible } = useListWindow(lines, () => 0);
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">4. Status 状态</Text>

    <Box :flexDirection="'row'">
      <Box :width="20"><Text bold>NAME</Text></Box>
      <Box :width="16"><Text bold>CONTAINERS</Text></Box>
      <Box :width="8"><Text bold>HTTP</Text></Box>
      <Box :flexGrow="1"><Text bold>NGINX</Text></Box>
    </Box>

    <Text v-if="props.error !== undefined" color="red">加载失败: {{ props.error }}</Text>
    <Text v-else-if="props.rows.length === 0" dimColor>（暂无项目）</Text>
    <template v-for="line in visible" :key="line.key">
      <Box v-if="!line.detail" :flexDirection="'row'">
        <Box :width="20"><Text wrap="truncate">{{ line.row.name }}</Text></Box>
        <Box :width="16">
          <Text wrap="truncate" :color="line.row.error !== undefined ? 'red' : undefined">{{ line.row.containers }}</Text>
        </Box>
        <Box :width="8">
          <Text wrap="truncate" :color="line.row.http === 'FAIL' ? 'red' : line.row.http === '-' ? undefined : 'green'">
            {{ line.row.http }}
          </Text>
        </Box>
        <Box :flexGrow="1">
          <Text wrap="truncate" :color="line.row.nginx === '✓' ? 'green' : line.row.nginx === '✗' ? 'red' : undefined">
            {{ line.row.nginx }}
          </Text>
        </Box>
      </Box>
      <!-- 单行降级详情（CLI status 的 error 行口径），不中断后续行 -->
      <Text v-else color="red">{{ line.row.error }}</Text>
    </template>
    <!-- 只读窗口截断提示：不引 j/k（本面板无选中语义，键位面不动）；行数按渲染行计 -->
    <Text v-if="lines.length > visible.length" dimColor>
      ↓ {{ lines.length - visible.length }} 行未显示（只读窗口）
    </Text>

    <Text dimColor>{{ PANEL_KEY_HINTS.status }}</Text>
  </Box>
</template>
