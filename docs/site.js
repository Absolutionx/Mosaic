const streams = document.querySelector('.streams');
const tiles = [...streams.querySelectorAll('button')];
const controls = document.querySelectorAll('[data-mode]');
const messages = document.querySelector('#messages');
const toggle = document.querySelector('#toggle');

const viewers = ['pixelpup','minty','zorbit','starling','echoes','nightowl','bluefox','orbit'];
const chat = [
  ['that view 😭','we made it!!','how long was the climb?','look at the castle','worth every step','glide from here!','please save first 😂','the music here 💜'],
  ['clean drift 🔥','those lights!','one more lap','that corner though','purple suits this car','rain makes it tricky','new best time?','photo finish!!'],
  ['hold that angle','two on the roof!','nice call','what a round','one more to go','watch left 👀','that was so close','gg team'],
  ['cat cam 🐈','perfect study vibes','the sun is setting','tea break?','love those plants','just finished my essay','so peaceful','goodnight chat 🌙']
];

let selected = 0;
let previous = 1;
function select(index) {
  if (selected !== index) {
    previous = selected;
    selected = index;
  }
  tiles.forEach((tile, i) => {
    tile.setAttribute('aria-pressed', i === index);
    tile.classList.toggle('lead', i === index || i === previous);
  });
  const title = document.createElement('b');
  title.textContent = '#' + tiles[index].textContent;
  messages.replaceChildren(title);
  chat[index].forEach((text, i) => {
    const line = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = viewers[(i + index) % viewers.length];
    line.append(name, text);
    messages.append(line);
  });
  messages.scrollTop = 0;
}

tiles.forEach((tile, index) => tile.addEventListener('click', () => select(index)));
select(0);
controls.forEach(control => control.addEventListener('click', () => {
  streams.dataset.layout = control.dataset.mode;
  controls.forEach(item => item.setAttribute('aria-pressed', item === control));
}));
toggle.addEventListener('click', () => {
  messages.hidden = !messages.hidden;
  toggle.setAttribute('aria-pressed', !messages.hidden);
});

// The main button fits the visitor's device: the Android app on an Android phone, and the list of downloads where there
// isn't one obvious file (a Mac can be either chip) or no app at all (iPhone).
const agent = navigator.userAgent;
const main = document.querySelector('#main-download');
const icons = {
  android: '<path d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM10.5 18.5h3"/>',
  any: '<use href="#download"/>'
};
function setMain(icon, label, also) {
  main.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + icons[icon] + '</svg>' + label;
  if (also) document.querySelector('.hero .other').textContent = also;
}
if (/Android/i.test(agent)) {
  main.dataset.platform = 'android';
  setMain('android', 'Download for Android', 'Also on Windows, macOS and Linux ↘');
} else if (!/Windows/i.test(agent)) {
  delete main.dataset.platform;
  main.href = '#downloads';
  setMain('any', 'See all downloads', 'For Windows, Android, macOS and Linux ↘');
}

// Keep the release page as a working fallback for missing assets or API limits.
async function resolveDownloads() {
  const repo = 'Absolutionx/Mosaic';
  const suffix = {windows: '_x64-setup.exe', android: '-android-arm64.apk', arm: '_aarch64.dmg', intel: '_x64.dmg', linux: '_amd64.deb'};
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest');
  if (!response.ok) return;
  const {assets, tag_name} = await response.json();
  document.querySelector('#version').textContent = tag_name + ' is out now';
  for (const link of document.querySelectorAll('[data-platform]')) {
    const asset = assets.find(file => file.name.endsWith(suffix[link.dataset.platform]));
    if (asset?.browser_download_url.startsWith('https://github.com/' + repo + '/releases/download/')) {
      link.href = asset.browser_download_url;
    }
  }
}
resolveDownloads().catch(() => console.info('Using GitHub release page for downloads.'));

// The replay uses sample scenes and reactions. No account or playback required.
const seek = document.querySelector('#seek');
const wave = document.querySelector('#wave');
const marks = [...document.querySelectorAll('[data-time]')];
const scenes = [
  ['quest', 'Into the valley', 'starling · is that the final castle?', 'bluefox · LOOK AT THAT VIEW'],
  ['arena', 'Overtime', 'echoes · cover the roof', 'orbit · WHAT A CLUTCH'],
  ['drift', 'Midnight drift', 'zorbit · last lap!', 'minty · HOW did that fit?!'],
  ['lofi', 'After hours', 'pixelpup · cozy vibes', 'nightowl · THE CAT IS BACK']
];
for (let x = 0; x <= 100; x++) {
  const bar = document.createElement('div');
  const distance = Math.min(...marks.map(mark => Math.abs(x - mark.dataset.time / 72)));
  bar.style.height = (7 + (x * 17 % 13) + 78 * Math.exp(-distance / 2.6)) + '%';
  wave.append(bar);
}
function updateReplay() {
  const seconds = seek.valueAsNumber;
  const [image, chapter, normal, peak] = scenes[Math.min(3, Math.floor(seconds / 1800))];
  const time = new Date(seconds * 1000).toISOString().slice(11, 19);
  document.querySelector('#stamp').textContent = time;
  seek.setAttribute('aria-valuetext', chapter + ' ' + time);
  document.querySelector('#still').src = image + '.webp';
  document.querySelector('#chapter').textContent = chapter;
  document.querySelector('#reaction').textContent = marks.some(mark => Math.abs(seconds - mark.dataset.time) < 120) ? peak : normal;
  wave.style.setProperty('--position', seconds / 72 + '%');
  marks.forEach(mark => mark.setAttribute('aria-pressed', seconds === Number(mark.dataset.time)));
}
marks.forEach(mark => mark.addEventListener('click', () => {
  seek.value = mark.dataset.time;
  updateReplay();
}));
seek.addEventListener('input', updateReplay);
updateReplay();

const handoff = document.querySelector('#switch');
handoff.addEventListener('click', () => {
  const onKick = handoff.closest('.sim').classList.toggle('done');
  document.querySelector('#signal').textContent = onKick ? 'Now watching luna_quest on Kick' : 'Watching lunaquest on Twitch';
  handoff.textContent = onKick ? 'Reset demo' : 'Simulate Twitch going offline';
});
const earn = document.querySelector('#earn');
earn.addEventListener('click', () => {
  const ready = earn.closest('.sim').classList.toggle('done');
  document.querySelector('#claim').textContent = ready ? '100% earned · Claimed automatically ✓' : '75% earned · Auto-claim on';
  earn.textContent = ready ? 'Reset demo' : 'Simulate earning a Drop';
});

const recording = document.querySelector('#recording');
const scrub = document.querySelector('#scrub');
// Local sample balance only. The bonus unlocks the second reward.
const bonus = document.querySelector('#bonus');
const balance = document.querySelector('#balance');
const activity = document.querySelector('#activity');
const rewards = document.querySelectorAll('[data-cost]');
let points = 950;
let claimed = false;
function showBalance(message) {
  balance.value = points.toLocaleString('en-US');
  activity.textContent = message;
  rewards.forEach(item => item.disabled = points < Number(item.dataset.cost));
  bonus.textContent = claimed ? 'Reset demo' : 'Simulate bonus';
}
bonus.addEventListener('click', () => {
  claimed = !claimed;
  points = claimed ? points + 50 : 950;
  showBalance(claimed ? '✓ Bonus auto-claimed · +50 points' : '#lunaquest · Bonus auto-claim on');
});
rewards.forEach(item => item.addEventListener('click', () => {
  points -= Number(item.dataset.cost);
  showBalance('You redeemed “' + item.dataset.reward + '” in #lunaquest');
}));
showBalance('#lunaquest · Bonus auto-claim on');
