<script lang="ts">
  import { ChevronUp, ChevronDown, X } from "@lucide/svelte";
  import Spinner from "./Spinner.svelte";

  interface Props {
    query: string;
    count: number;
    current: number;
    onnext: () => void;
    onprev: () => void;
    onclose: () => void;
    busy?: boolean;
  }

  let { query = $bindable(""), count, current, onnext, onprev, onclose, busy = false }: Props = $props();

  function autofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) onprev();
      else onnext();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onclose();
    }
  }
</script>

<div class="flex items-center gap-1 border-b border-border bg-surface px-2 py-1" data-testid="find-bar" data-own-escape>
  <input
    class="input h-7 min-w-0 max-w-64 flex-1"
    data-testid="find-input"
    aria-label="Find in document"
    placeholder="Find"
    bind:value={query}
    data-autofocus
    use:autofocus
    onkeydown={onKey}
  />
  {#if busy}
    <Spinner size={14} label="Searching" />
  {/if}
  <span class="whitespace-nowrap px-1.5 text-xs tabular-nums text-muted" data-testid="find-count">
    {#if count > 0}{current + 1} of {count}{:else if !busy && query.trim()}No results{/if}
  </span>
  <button type="button" class="icon-btn h-7 w-7" aria-label="Previous match" disabled={count === 0} onclick={onprev}>
    <ChevronUp size={16} />
  </button>
  <button type="button" class="icon-btn h-7 w-7" aria-label="Next match" disabled={count === 0} onclick={onnext}>
    <ChevronDown size={16} />
  </button>
  <button type="button" class="icon-btn h-7 w-7" aria-label="Close find" onclick={onclose}>
    <X size={16} />
  </button>
</div>
