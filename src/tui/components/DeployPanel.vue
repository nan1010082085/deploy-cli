<script setup lang="ts">
import { Box, Text } from '@vue-tui/runtime';
import { ScrollBox } from '@vue-tui/components';
import type { StepVm, StepStatus } from '../composables/useDeployRun';
import type { StepName } from '../../core/deploy';

/**
 * Deploy 面板（spec 6.4）：流水线步骤条 update→pre→build→up→nginx→health→post（R10）+ 实时日志流。
 * 只吃 ViewModel（useDeployRun）；发起部署入口在 Projects 面板 d（App 接线）。
 * 失败即停视觉呈现：fail 步标「失败」，其后步骤标「跳过」。
 */
const props = defineProps<{
  /** 当前/最近部署项目名（undefined=空态） */
  projectName?: string;
  steps: readonly StepVm[];
  lines: readonly string[];
  running: boolean;
  done?: 'ok' | 'fail';
  failedStep?: StepName;
}>();

const STATUS_TEXT: Record<StepStatus, string> = {
  pending: '待执行',
  running: '进行中',
  ok: '成功',
  fail: '失败',
  skipped: '跳过',
};

const STATUS_MARK: Record<StepStatus, string> = {
  pending: '○',
  running: '▸',
  ok: '✓',
  fail: '✗',
  skipped: '-',
};

const STATUS_COLOR: Record<StepStatus, 'green' | 'red' | 'yellow' | 'cyan' | undefined> = {
  pending: undefined,
  running: 'cyan',
  ok: 'green',
  fail: 'red',
  skipped: 'yellow',
};
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">3. Deploy 部署</Text>

    <Text v-if="props.projectName === undefined" dimColor>（暂无部署任务——Projects 面板 n 新建、选中项目按 d 部署）</Text>
    <template v-else>
      <Text v-if="props.running" color="cyan">部署中: {{ props.projectName }}</Text>
      <Text v-else-if="props.done === 'ok'" color="green">部署成功: {{ props.projectName }}</Text>
      <Text v-else-if="props.done === 'fail'" color="red">部署失败: {{ props.projectName }}（步骤: {{ props.failedStep ?? '未知' }}）</Text>
      <Text v-else>待部署: {{ props.projectName }}</Text>

      <!-- 步骤条（R10 顺序，失败即停=后续「跳过」） -->
      <Box v-for="s in props.steps" :key="s.key" :flexDirection="'row'">
        <Box :width="2"><Text :color="STATUS_COLOR[s.status]">{{ STATUS_MARK[s.status] }}</Text></Box>
        <Box :width="22"><Text wrap="truncate" :bold="s.status === 'running'">{{ s.label }}</Text></Box>
        <Box :flexGrow="1"><Text :color="STATUS_COLOR[s.status]" wrap="truncate">{{ STATUS_TEXT[s.status] }}</Text></Box>
      </Box>

      <!-- 实时日志流 -->
      <Text bold>日志流:</Text>
      <Text v-if="props.lines.length === 0" dimColor>（暂无日志）</Text>
      <ScrollBox v-else :flexGrow="1">
        <Box :flexDirection="'column'">
          <Text v-for="(line, i) in props.lines" :key="i" wrap="truncate">{{ line }}</Text>
        </Box>
      </ScrollBox>
    </template>

    <Text dimColor>步骤条实时状态 · 全量日志见 Output 面板</Text>
  </Box>
</template>
