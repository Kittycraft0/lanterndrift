// One bot, one course, compared with the best person. Usage: node example.js [course]
// Uses mineflayer from the bridge next door; in your own project require your own.
const mineflayer = require('../bridge/node_modules/mineflayer');
const trials = require('./helper.js')();
const course = process.argv[2] || 'terrain';
const bot = mineflayer.createBot({ host: 'play.kittycraft0.online', username: 'TrialExample', auth: 'offline', version: '1.21.11' });
bot.once('spawn', async () => {
  try {
    await new Promise((r) => setTimeout(r, 2000));
    const run = await trials.play(bot, course, async (t) => {
      const goal = t.course.goals.find((g) => g.type === 'reach');
      if (!goal) throw new Error('this simple example only walks');
      const to = t.at((goal.box[0] + goal.box[3]) / 2, 0, (goal.box[2] + goal.box[5]) / 2);
      while (!t.over) { // straight ahead, always jumping: good enough for flat courses only
        await bot.lookAt(to.offset(0, bot.entity.position.y + 1.6 - to.y, 0), true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        bot.setControlState('jump', true);
        await new Promise((r) => setTimeout(r, 50));
      }
    }, { mode: 'open', leave: true });
    console.log(run.meta.status, run.meta.reason, run.meta.ms + ' ms', run.meta.stats, run.error || '');
    const person = await trials.best(course, { bot: false });
    console.log(person ? trials.compare(person, run) : 'No person has finished this course yet.');
  } catch (e) { console.error(e.message); }
  setTimeout(() => { bot.quit(); process.exit(); }, 1500);
});
