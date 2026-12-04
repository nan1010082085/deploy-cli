<script setup lang="ts">
import { computed } from 'vue';
import { Box, Text, useInput } from '@vue-tui/runtime';
import { keyName, useModalGate } from '../composables/useKeymap';
import { useWizard, TYPE_OPTIONS, type CreateResult } from '../composables/useWizard';
import type { createManagedProject } from '../../core/project';
import ConfirmModal from './ConfirmModal.vue';

/**
 * 创建向导（spec 6.4 Projects 入口；M2-T6）：三步=选类型→填输入（非法即时提示）→预览生成物→确认落盘。
 * 落盘走 createManagedProject（Task 3 冻结签名），输出路径恒托管目录；预览步生成物内容可见再经 ConfirmModal 确认。
 * concern④：compose 型缺 compose 文件不允许完成（二选一引导：放文件进托管目录 / 改走 image 型）。
 * 只吃 ViewModel（useWizard 状态机）；动作经 emit 交 App。挂模态闸（R17 机制）：向导打开期间全局键停用。
 */
const props = defineProps<{
  /** 落盘执行面（测试注入；缺省走 core createManagedProject） */
  create?: typeof createManagedProject;
  /** compose 型就位检查（测试注入；缺省走 core managedComposeExists） */
  composeExists?: (name: string) => boolean;
}>();

const emit = defineEmits<{
  created: [result: CreateResult];
  close: [];
}>();

// 向导独占输入（R17 模态闸复用）：期间 1-6/q/? 全局键停用，表单字符不得被全局键截走
useModalGate(() => true);

const w = useWizard({
  create: props.create,
  composeExists: props.composeExists,
  onCreated: (result) => emit('created', result),
  onClose: () => emit('close'),
});

useInput((event) => {
  const name = keyName(event);
  if (name !== undefined) w.handleKey(name);
});

const stepTitle = computed(() => {
  if (w.created.value !== undefined) return '创建成功';
  if (w.step.value === 'type') return `创建向导 · 第 1 步：选择项目类型（输出恒落托管目录）`;
  if (w.step.value === 'form') return `创建向导 · 第 2 步：填写输入（${w.projectType.value} 型）`;
  return '创建向导 · 第 3 步：预览生成物';
});

const previewLines = computed(() => w.previewYaml.value.split('\n'));
const composeLines = computed(() => (w.previewCompose.value ?? '').split('\n'));
</script>

<template>
  <Box :flexDirection="'column'" :flexGrow="1" :borderStyle="'round'" :borderColor="'cyan'" :padding="1">
    <Text bold color="cyan">{{ stepTitle }}</Text>

    <!-- 创建完成视图 -->
    <template v-if="w.created.value !== undefined">
      <Text color="green">✓ 创建成功: {{ w.created.value.config.name }}</Text>
      <Text>目录: {{ w.created.value.dir }}</Text>
      <Text>已自动注册进 config.json（Projects 面板可见，可按 d 部署）</Text>
      <Text dimColor>enter/esc 关闭向导</Text>
    </template>

    <!-- 第 1 步：选类型 -->
    <template v-else-if="w.step.value === 'type'">
      <Box v-for="(opt, i) in TYPE_OPTIONS" :key="opt.value" :flexDirection="'row'">
        <Box :width="2"><Text :color="i === w.typeSel.value ? 'cyan' : undefined">{{ i === w.typeSel.value ? '>' : ' ' }}</Text></Box>
        <Box :width="10"><Text wrap="truncate" :bold="i === w.typeSel.value">{{ opt.label }}</Text></Box>
        <Box :flexGrow="1"><Text wrap="truncate" dimColor>{{ opt.desc }}</Text></Box>
      </Box>
      <Text dimColor>↑/↓/j/k 选择 · enter 下一步 · esc 退出向导</Text>
    </template>

    <!-- 第 2 步：填输入（非法即时提示） -->
    <template v-else-if="w.step.value === 'form'">
      <Box v-for="(f, i) in w.fields.value" :key="f.key" :flexDirection="'column'">
        <Box :flexDirection="'row'">
          <Box :width="2"><Text :color="i === w.fieldSel.value ? 'cyan' : undefined">{{ i === w.fieldSel.value ? '▸' : ' ' }}</Text></Box>
          <Box :width="12"><Text :bold="i === w.fieldSel.value" wrap="truncate">{{ f.label }}:</Text></Box>
          <Box :flexGrow="1">
            <Text :bold="i === w.fieldSel.value" wrap="truncate">
              {{ f.value }}<Text v-if="i === w.fieldSel.value" color="cyan">_</Text>
            </Text>
          </Box>
        </Box>
        <Text v-if="f.error !== undefined" color="red">  {{ f.error }}</Text>
      </Box>
      <Text v-if="w.message.value !== undefined" color="red">{{ w.message.value }}</Text>
      <Text dimColor>↑/↓/tab 换字段 · 输入即编辑 · enter 预览生成物 · esc 返回</Text>
    </template>

    <!-- 第 3 步：预览生成物（落盘前可见再确认） -->
    <template v-else>
      <Text>输出目录: {{ w.targetDir.value }}</Text>
      <Text bold>--- deploy.yaml ---</Text>
      <Text v-for="(line, i) in previewLines" :key="`yaml-${i}`" wrap="truncate">{{ line }}</Text>
      <template v-if="w.previewCompose.value !== undefined">
        <Text bold>--- docker-compose.yml（image 型自动生成）---</Text>
        <Text v-for="(line, i) in composeLines" :key="`compose-${i}`" wrap="truncate">{{ line }}</Text>
      </template>
      <!-- concern④：compose 型二选一引导 -->
      <template v-if="w.projectType.value === 'compose'">
        <Text v-for="(line, i) in w.guidance.value" :key="`guide-${i}`" :color="i === 0 ? 'yellow' : undefined">{{ line }}</Text>
      </template>
      <Text v-if="w.message.value !== undefined" color="red">{{ w.message.value }}</Text>
      <Text dimColor>enter 确认创建 · c 重新检查 compose 文件 · esc 返回修改</Text>
    </template>

    <!-- 落盘确认（破坏性/落盘动作走 ConfirmModal） -->
    <ConfirmModal
      :visible="w.confirmOpen.value"
      :message="`确认创建托管项目 ${w.fields.value.find((f) => f.key === 'name')?.value ?? ''} 于 ${w.targetDir.value}？`"
      @confirm="w.confirm()"
      @cancel="w.cancelConfirm()"
    />
  </Box>
</template>
