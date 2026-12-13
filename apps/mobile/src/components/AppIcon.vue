<script setup lang="ts">
defineProps<{ name: string }>();
const paths: Record<string, string> = {
  check: "M5 12l4 4L19 6",
  folder: "M3 6h7l2 2h9v12H3z",
  file: "M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6 M9 17h6",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  task: "M12 3v18 M3 12h18",
  history: "M3 11a9 9 0 1 1 2 7 M3 4v7h7 M12 7v5l3 2",
  more: "M4 12h.01 M12 12h.01 M20 12h.01",
  computer: "M3 4h18v12H3z M8 21h8 M12 16v5",
  palette:
    "M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-4 2 2 0 0 1 1-4h3a3 3 0 0 0 3-3c0-4-4-7-9-7 M7 9h.01 M10 6h.01 M15 6h.01 M18 9h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M12 11v6 M12 7h.01",
  back: "M19 12H5 M12 5l-7 7 7 7",
  chevron: "M9 5l7 7-7 7",
  refresh: "M20 7a9 9 0 1 0 1 8 M20 3v5h-5",
  send: "M21 3l-7 18-4-7-7-4z M10 14L21 3",
  stop: "M6 6h12v12H6z",
  play: "M8 5v14l11-7z",
  code: "M8 9l-3 3 3 3 M16 9l3 3-3 3 M14 5l-4 14",
  server: "M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01 M12 7h6 M12 17h6",
  trash: "M4 7h16 M9 7V4h6v3 M7 7l1 14h8l1-14 M10 11v6 M14 11v6",
  close: "M6 6l12 12 M18 6L6 18",
  edit: "M4 20h4L19 9l-4-4L4 16v4z M13 7l4 4",
  agent:
    "M9 3h6 M12 3v3 M5 6h14v14H5z M9 11h.01 M15 11h.01 M9 16h6 M2 10v6 M22 10v6",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  "eye-off":
    "M17.94 17.94A10 10 0 0 1 12 19c-6.5 0-10-7-10-7a17.6 17.6 0 0 1 4.06-4.94 M9.9 5.24A9.5 9.5 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.16 3.19 M14.12 14.12a3 3 0 1 1-4.24-4.24 M2 2l20 20",
  scan: "M3 7V5a2 2 0 0 1 2-2h2 M17 3h2a2 2 0 0 1 2 2v2 M21 17v2a2 2 0 0 1-2 2h-2 M7 21H5a2 2 0 0 1-2-2v-2 M7 8h4v4H7z M13 12h4v4h-4z M13 8h4 M7 16h4",
};
</script>
<template>
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="paths[name] || paths.info!" />
  </svg>
</template>
