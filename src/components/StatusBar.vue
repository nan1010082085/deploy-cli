<script setup lang="ts">
import { Box, Text } from '@vue-tui/runtime';

defineProps<{
  tunnelCount: number;
  focus: 'tunnels' | 'deploy' | 'output';
  runningDeploy: string | null;
}>();
</script>

<template>
  <Box :flexDirection="'row'" :paddingX="1" :flexShrink="0">
    <Text :color="tunnelCount > 0 ? 'green' : 'gray'">
      {{ tunnelCount }} tunnels running
    </Text>
    <Text dimColor> │ </Text>
    <Text dimColor>focus: </Text>
    <Text bold>{{ focus }}</Text>
    <Text v-if="runningDeploy" dimColor> │ </Text>
    <Text v-if="runningDeploy" color="yellow">{{ runningDeploy }}</Text>
    <Text dimColor> │ [Tab] switch [n]ew [r]escan [q] quit</Text>
  </Box>
</template>
