<script setup>
import { ref, onMounted, computed } from 'vue'
import { Vue3Lottie } from 'vue3-lottie'
import discoAnimation from './assets/disco.json'

const WORKER_PROXY_URL = 'https://swr1-rewind-proxy.vltir.workers.dev'
const SWR_HOOKS_ORIGIN = 'https://hooks.swr.de'
const SECONDS_TO_CUT = 7.3
const MAX_FETCH_RETRIES = 5
const RETRY_DELAY_MS = 400
const REWIND_DELAY_MS = 600

const songs = ref([])
const currentSong = ref(null)
const isPlaying = ref(false)
const isRevealed = ref(false)
const statusMessage = ref('Lade Liste...')

const nextAudioPackage = ref(null)
const currentAudioPackage = ref(null)
const nextSong = ref(null)
const isReady = ref(false)

let audioCtx = null
let currentSourceNode = null
let rewindTimeoutId = null

const rewindSound = new Audio(`${import.meta.env.BASE_URL}rewind.mp3`)
rewindSound.volume = 0.5

const buttonText = computed(() => {
  if (songs.value.length === 0) return 'Lade Datenbank...'
  if (!currentSong.value) return isReady.value ? 'Spiel starten' : 'Lade Start...'
  if (!isRevealed.value) return 'Auflösen'
  if (!isReady.value) return 'Lade nächsten...'
  return 'Nächster Song'
})

function buildAudioUrl(originalUrl) {
  if (import.meta.env.DEV) {
    return originalUrl.replace(SWR_HOOKS_ORIGIN, '/swr-proxy')
  }
  return `${WORKER_PROXY_URL}/?url=${encodeURIComponent(originalUrl)}`
}

function createReversedBuffers(fullBuffer) {
  const samplesToCut = Math.floor(fullBuffer.sampleRate * SECONDS_TO_CUT)
  const newLength = Math.max(0, fullBuffer.length - samplesToCut)

  const reversedBuffer = audioCtx.createBuffer(
      fullBuffer.numberOfChannels,
      newLength,
      fullBuffer.sampleRate,
  )
  const forwardBuffer = audioCtx.createBuffer(
      fullBuffer.numberOfChannels,
      newLength,
      fullBuffer.sampleRate,
  )

  for (let i = 0; i < fullBuffer.numberOfChannels; i++) {
    const cutData = fullBuffer.getChannelData(i).subarray(0, newLength)
    forwardBuffer.getChannelData(i).set(cutData)

    const reversedData = cutData.slice()
    Array.prototype.reverse.call(reversedData)
    reversedBuffer.getChannelData(i).set(reversedData)
  }

  return { forward: forwardBuffer, reversed: reversedBuffer }
}

onMounted(async () => {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext
  audioCtx = new AudioContextClass()

  try {
    const res = await fetch(`${import.meta.env.BASE_URL}swr1_songs.json`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)

    const data = await res.json()
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('Empty song list')
    }

    songs.value = data
    statusMessage.value = `${songs.value.length} Songs in der Datenbank.`
    await prepareNextSong()
  } catch (e) {
    console.error('Failed to load song database:', e)
    statusMessage.value = 'Fehler: JSON nicht gefunden.'
  }
})

async function prepareNextSong(retries = 0) {
  if (songs.value.length === 0) return
  isReady.value = false

  let randomIndex
  do {
    randomIndex = Math.floor(Math.random() * songs.value.length)
  } while (
      currentSong.value &&
      songs.value[randomIndex].audio === currentSong.value.audio &&
      songs.value.length > 1
      )

  const selectedSong = songs.value[randomIndex]

  try {
    const response = await fetch(buildAudioUrl(selectedSong.audio))
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const arrayBuffer = await response.arrayBuffer()
    const fullBuffer = await audioCtx.decodeAudioData(arrayBuffer)

    nextSong.value = selectedSong
    nextAudioPackage.value = createReversedBuffers(fullBuffer)
    isReady.value = true

    if (!currentSong.value) {
      statusMessage.value = 'Bereit zum Start!'
    }
  } catch (e) {
    console.error(`Failed to prepare hook (${selectedSong.audio}):`, e)
    if (retries < MAX_FETCH_RETRIES) {
      statusMessage.value = 'Hook nicht erreichbar, lade nächsten...'
      setTimeout(() => prepareNextSong(retries + 1), RETRY_DELAY_MS)
    } else {
      statusMessage.value = 'Fehler: Konnte keinen Hook laden.'
    }
  }
}

async function handleMainAction() {
  if (!currentSong.value || isRevealed.value) {
    await playNextReadySong()
  } else {
    revealAndPlayOriginal()
  }
}

async function playNextReadySong() {
  if (!isReady.value || !nextAudioPackage.value) return
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume()
  }

  clearTimeout(rewindTimeoutId)
  stopAudio()

  isRevealed.value = false
  isPlaying.value = true
  currentSong.value = nextSong.value
  currentAudioPackage.value = nextAudioPackage.value

  try {
    rewindSound.currentTime = 0
    await rewindSound.play()
  } catch (e) {
    console.warn('Rewind sound playback failed:', e)
  }

  statusMessage.value = 'Spule zurück...'

  const audioToPlay = currentAudioPackage.value.reversed
  rewindTimeoutId = setTimeout(() => {
    playBuffer(audioToPlay)
    statusMessage.value = 'Läuft rückwärts...'
  }, REWIND_DELAY_MS)

  nextAudioPackage.value = null
  isReady.value = false
  prepareNextSong()
}

function revealAndPlayOriginal() {
  clearTimeout(rewindTimeoutId)
  stopAudio()

  isPlaying.value = true
  isRevealed.value = true
  statusMessage.value = 'Original wird abgespielt!'

  if (currentAudioPackage.value?.forward) {
    playBuffer(currentAudioPackage.value.forward)
  }
}

function playBuffer(buffer) {
  stopAudio()

  const source = audioCtx.createBufferSource()
  source.buffer = buffer
  source.connect(audioCtx.destination)
  currentSourceNode = source
  source.start()

  source.onended = () => {
    if (currentSourceNode === source) {
      isPlaying.value = false
      currentSourceNode = null
      if (!isRevealed.value) {
        statusMessage.value = 'Zu Ende. Weißt du es?'
      }
    }
  }
}

function stopAudio() {
  if (!currentSourceNode) return

  try {
    currentSourceNode.onended = null
    currentSourceNode.stop()
  } catch {
    // Already stopped sources throw in Web Audio.
  }
  currentSourceNode = null
}
</script>

<template>
  <div class="container">
    <div class="card">
      <div class="lottie-wrapper">
        <Vue3Lottie
            :animation-data="discoAnimation"
            :height="120"
            :width="120"
        />
      </div>
      <div class="header">
        <h1>SWR1 Rewind</h1>
        <div class="status-bar">{{ statusMessage }}</div>
      </div>

      <div class="result-area">
        <div class="result-content" :class="{ visible: isRevealed && currentSong }">
          <h2 v-if="currentSong">{{ currentSong.title }}</h2>
          <h3 v-if="currentSong">{{ currentSong.artist }}</h3>
          <div v-else>&nbsp;</div>
        </div>
      </div>

      <div class="controls">
        <button
            @click="handleMainAction"
            :disabled="(!isReady && !currentSong) || (isRevealed && !isReady)"
            class="main-btn"
        >
          {{ buttonText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.container {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  color: white;
  font-family: 'Segoe UI', sans-serif;
}

.card {
  background: #2c2c2c;
  padding: 2.5rem;
  border-radius: 16px;
  text-align: center;
  width: 90vw;
  max-width: 420px;
  box-sizing: border-box;
  box-shadow: 0 15px 40px rgba(0, 0, 0, 0.6);
  display: flex;
  flex-direction: column;
  gap: 20px;
}

h1 {
  color: #ffcc00;
  margin: 0;
  font-size: 1.8rem;
  letter-spacing: -0.5px;
}

.status-bar {
  height: 20px;
  font-size: 0.9rem;
  color: #888;
  margin-top: 5px;
}

.result-area {
  height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-top: 1px solid #3a3a3a;
  border-bottom: 1px solid #3a3a3a;
  background: rgba(0, 0, 0, 0.1);
  border-radius: 8px;
}

.result-content {
  opacity: 0;
  transform: translateY(10px);
  transition: none;
}

.result-content.visible {
  opacity: 1;
  transform: translateY(0);
  transition: all 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}

.result-content h2 {
  margin: 0;
  color: #fff;
  font-size: 1.4rem;
  line-height: 1.2;
}

.result-content h3 {
  margin: 5px 0 0 0;
  color: #aaa;
  font-weight: normal;
  font-size: 1rem;
}

.controls {
  display: flex;
  flex-direction: column;
}

.main-btn {
  background: #ffcc00;
  color: #222;
  padding: 18px;
  font-size: 1.2rem;
  border: none;
  border-radius: 12px;
  cursor: pointer;
  font-weight: 800;
  transition: all 0.2s ease;
  width: 100%;
  box-shadow: 0 4px 0 rgba(0, 0, 0, 0.2);
}

.main-btn:active {
  transform: translateY(2px);
  box-shadow: none;
}

.main-btn:disabled {
  background: #444;
  color: #888;
  cursor: wait;
  box-shadow: none;
}
</style>

<style>
body,
html {
  margin: 0;
  padding: 0;
  height: 100%;
  background-color: #1a1a1a;
}
</style>