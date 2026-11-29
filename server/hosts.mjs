// Chet Churro hosts every show (the other hosts are shelved). Voice IDs can be overridden with HOST_VOICES='{"chet":"..."}'.
const override = (() => { try { return JSON.parse(process.env.HOST_VOICES || '{}'); } catch { return {}; } })();
export const HOSTS = [
  { id: 'chet', name: 'Chet Churro', img: '/theme/hosts/chet-churro.webp', anim: '/theme/hosts/anim/chet-churro', voice: 'cZzlm7itFKvYYE30efU6', pitch: "[purring] Mis amigos... choose Chet. [chuckles] I am crispy, I am sweet, and I am... irresistible." },
].map((h) => ({ ...h, voice: override[h.id] || h.voice }));
export const hostById = (id) => HOSTS.find((h) => h.id === id) || HOSTS[0];
// Hosts without a saved voice borrow the headliner's so narration never goes silent.
export const voiceFor = (h) => h.voice || HOSTS[0].voice;
