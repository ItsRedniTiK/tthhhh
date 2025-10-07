require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, AttachmentBuilder, PermissionsBitField } = require('discord.js');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const PREFIX = process.env.PREFIX || '!';
const TOKEN = process.env.TOKEN;
if (!TOKEN) {
  console.error('No TOKEN found in .env');
  process.exit(1);
}

const dataDir = path.join(__dirname, 'data');
const assetsDir = path.join(__dirname, 'assets');
const dbPath = path.join(dataDir, 'db.json');

async function ensureDirs() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(assetsDir, { recursive: true });
}

let db = {};
async function loadDB() {
  try {
    const raw = await fs.readFile(dbPath, 'utf8');
    db = JSON.parse(raw || '{}');
  } catch (e) {
    db = {};
    await saveDB();
  }
}
async function saveDB() {
  await fs.writeFile(dbPath, JSON.stringify(db, null, 2), 'utf8');
}

function getGuildConfig(gid) {
  if (!db[gid]) {
    db[gid] = {
      welcomeChannelId: null,
      welcomeMessage: 'Welcome to {server}, {user} — make yourself at home!',
      welcomeImagePath: path.join(assetsDir, 'welcome.png'),
      rulesChannelId: null,
      rulesMessage: '1) Be respectful\n2) No spam or hate\n3) Have fun and make friends',
      announceChannelId: null,
      autoRoleId: null,
      customRoleId: null,
      twitterUsername: null,
      spotifyArtistId: null,
      socialLinks: {
        twitter: '',
        instagram: '',
        youtube: '',
        spotify: '',
        tiktok: ''
      },
      lastTwitterId: null,
      lastSpotifyRelease: null,
      roleAnnounceChannelId: null
    };
  }
  return db[gid];
}

let spotifyToken = null;
let lastTokenTime = 0;

async function getSpotifyToken() {
  if (spotifyToken && Date.now() - lastTokenTime < 3600000) { // 1 hour
    return spotifyToken;
  }
  try {
    const auth = Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });
    const data = await res.json();
    spotifyToken = data.access_token;
    lastTokenTime = Date.now();
    return spotifyToken;
  } catch (err) {
    console.error('Error getting Spotify token:', err);
    return null;
  }
}

async function checkTwitter(guild, cfg) {
  if (!process.env.TWITTER_BEARER_TOKEN) return;
  try {
    const res = await fetch(`https://api.twitter.com/2/users/by/username/${cfg.twitterUsername}/tweets?max_results=5&tweet.fields=created_at`, {
      headers: { 'Authorization': `Bearer ${process.env.TWITTER_BEARER_TOKEN}` }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.data && data.data.length > 0) {
      const latestTweet = data.data[0];
      if (!cfg.lastTwitterId || latestTweet.id > cfg.lastTwitterId) {
        cfg.lastTwitterId = latestTweet.id;
        await saveDB();
        const ch = guild.channels.cache.get(cfg.announceChannelId);
        if (ch) {
          const embed = new EmbedBuilder()
            .setTitle('New Post on Social Media')
            .setDescription(latestTweet.text)
            .setURL(`https://twitter.com/${cfg.twitterUsername}/status/${latestTweet.id}`)
            .setColor('#1DA1F2')
            .setTimestamp(latestTweet.created_at);
          await ch.send({ embeds: [embed] });
        }
      }
    }
  } catch (err) {
    console.error('Error checking Twitter:', err);
  }
}

async function checkSpotify(guild, cfg) {
  const token = await getSpotifyToken();
  if (!token) return;
  try {
    const res = await fetch(`https://api.spotify.com/v1/artists/${cfg.spotifyArtistId}/albums?include_groups=album,single&market=US&limit=5`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data.items && data.items.length > 0) {
      const latest = data.items[0];
      const releaseDate = latest.release_date;
      if (!cfg.lastSpotifyRelease || new Date(releaseDate) > new Date(cfg.lastSpotifyRelease)) {
        cfg.lastSpotifyRelease = releaseDate;
        await saveDB();
        const ch = guild.channels.cache.get(cfg.announceChannelId);
        if (ch) {
          const embed = new EmbedBuilder()
            .setTitle(`New Music Drop: ${latest.name}`)
            .setDescription(latest.description || 'Check it out!')
            .setURL(latest.external_urls.spotify)
            .setThumbnail(latest.images[0]?.url)
            .setColor('#1DB954')
            .setTimestamp(latest.release_date);
          await ch.send({ embeds: [embed] });
        }
      }
    }
  } catch (err) {
    console.error('Error checking Spotify:', err);
  }
}

const commandAliases = {
  'h': 'help',
  'swc': 'setwelcomechannel',
  'swm': 'setwelcomemsg',
  'swi': 'setwelcomeimage',
  'src': 'setruleschannel',
  'srm': 'setrulesmsg',
  'sac': 'setannouncechannel',
  'ann': 'announce',
  'cfg': 'config',
  'tw': 'testwelcome',
  'sar': 'setautorole',
  'scr': 'setcustomrole',
  'gr': 'giverole',
  'cr': 'createrole',
  'st': 'settwitter',
  'ssp': 'setspotify',
  'ss': 'setsocial',
  'sos': 'socials',
  'srac': 'setroleannouncechannel',
  'cb': 'checkbio'
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildPresences
  ],
});

client.once('ready', () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const cfg = getGuildConfig(guild.id);
      if (cfg.twitterUsername) await checkTwitter(guild, cfg);
      if (cfg.spotifyArtistId) await checkSpotify(guild, cfg);
    }
  }, 300000);
});

async function checkUserBio(member, cfg) {
  try {
    const startTime = Date.now();
    const userProfile = await Promise.race([
      member.user.fetch(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Profile fetch timeout')), 5000))
    ]);
    const activities = member.presence?.activities || [];
    const customStatus = activities.find(a => a.type === 4)?.state || '';
    const hasLink = (userProfile.bio && userProfile.bio.includes('.gg/ifeelredd')) || customStatus.includes('.gg/ifeelredd');
    console.log(`checkUserBio: User=${member.user.tag}, Bio=${userProfile.bio}, Status=${customStatus}, HasLink=${hasLink}, RoleId=${cfg.customRoleId}, AnnounceCh=${cfg.roleAnnounceChannelId}, Time=${Date.now() - startTime}ms`);
    
    if (hasLink && cfg.customRoleId && !member.roles.cache.has(cfg.customRoleId)) {
      const role = member.guild.roles.cache.get(cfg.customRoleId);
      if (role && member.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
        await member.roles.add(role).catch(err => console.error('Error assigning custom role:', err));
        const announceCh = member.guild.channels.cache.get(cfg.roleAnnounceChannelId);
        if (announceCh) {
          const embed = new EmbedBuilder()
            .setTitle('New Supporter!')
            .setDescription(`Congrats <@${member.id}> for adding .gg/ifeelredd to their bio or status and getting the ${role} role!\nflex on em in #yapping`)
            .setColor('#00FF00')
            .setTimestamp();
          await announceCh.send({ embeds: [embed] });
        }
      }
    } else if (!hasLink && cfg.customRoleId && member.roles.cache.has(cfg.customRoleId)) {
      const role = member.guild.roles.cache.get(cfg.customRoleId);
      if (role && member.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
        await member.roles.remove(role).catch(err => console.error('Error removing custom role:', err));
      }
    }
  } catch (err) {
    console.error('Error in checkUserBio:', err);
  }
}

client.on('guildMemberAdd', async member => {
  try {
    const cfg = getGuildConfig(member.guild.id);
    let channel = member.guild.channels.cache.get(cfg.welcomeChannelId)
      || member.guild.systemChannel
      || member.guild.channels.cache.find(c => c.name === 'welcome' && c.isTextBased());

    if (channel) {
      const embed = new EmbedBuilder()
        .setColor('#ff0000')
        .setTitle(`👋 Welcome, ${member.user.username}!`);
      const messageText = (cfg.welcomeMessage || '').replace('{user}', `<@${member.id}>`).replace('{username}', member.user.username).replace('{server}', member.guild.name);
      embed.setDescription(messageText);

      const files = [];
      if (cfg.welcomeImagePath && fsSync.existsSync(cfg.welcomeImagePath)) {
        const imageName = path.basename(cfg.welcomeImagePath);
        files.push(new AttachmentBuilder(cfg.welcomeImagePath, { name: imageName }));
        embed.setImage(`attachment://${imageName}`);
      }

      await channel.send({ embeds: [embed], files });
    }

    if (cfg.autoRoleId) {
      const role = member.guild.roles.cache.get(cfg.autoRoleId);
      if (role && member.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
        await member.roles.add(role).catch(err => console.error('Error assigning autorole:', err));
      }
    }

    await checkUserBio(member, cfg);
  } catch (err) {
    console.error('Error in guildMemberAdd:', err);
  }
});

client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    const cfg = getGuildConfig(newMember.guild.id);
    if (!cfg.customRoleId) return;
    await checkUserBio(newMember, cfg);
  } catch (err) {
    console.error('Error in guildMemberUpdate:', err);
  }
});

client.on('messageCreate', async message => {
  if (message.author.bot) return;
  if (!message.guild) return;
  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/ +/);
  let cmd = args.shift().toLowerCase();

  cmd = commandAliases[cmd] || cmd;

  const hasManage = message.member.permissions.has(PermissionsBitField.Flags.ManageGuild);
  const hasManageRoles = message.member.permissions.has(PermissionsBitField.Flags.ManageRoles);

  if (cmd === 'help') {
    const help = new EmbedBuilder()
      .setTitle('Bot Help')
      .setColor('#ff0000')
      .setDescription(
`**Prefix:** ${PREFIX}
**Admin commands (Manage Server or Manage Roles required):**
• ${PREFIX}setwelcomechannel (#swc) #channel
• ${PREFIX}setwelcomemsg (#swm) your message (use {user} {username} {server})
• ${PREFIX}setwelcomeimage (#swi) (attach an image) OR ${PREFIX}setwelcomeimage <url>
• ${PREFIX}setruleschannel (#src) #channel
• ${PREFIX}setrulesmsg (#srm) your rules text
• ${PREFIX}setannouncechannel (#sac) #channel
• ${PREFIX}announce (#ann) your message
• ${PREFIX}setautorole (#sar) @role
• ${PREFIX}setcustomrole (#scr) @role
• ${PREFIX}giverole (#gr) @user @role
• ${PREFIX}createrole (#cr) name [color]
• ${PREFIX}settwitter (#st) <username>
• ${PREFIX}setspotify (#ssp) <artist_id>
• ${PREFIX}setsocial (#ss) <platform> <link> (twitter, instagram, youtube, spotify, tiktok)
• ${PREFIX}setroleannouncechannel (#srac) #channel
• ${PREFIX}checkbio (#cb) @user

**User commands:**
• ${PREFIX}rules — posts rules in the configured rules channel (or current)
• ${PREFIX}testwelcome (#tw) — test welcome message (sends test to current or mentioned channel)
• ${PREFIX}config (#cfg) — show server config
• ${PREFIX}socials (#sos) — post social media links (current channel)`
      );
    return message.channel.send({ embeds: [help] });
  }

  if (cmd === 'setwelcomechannel') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const ch = message.mentions.channels.first();
    if (!ch) return message.reply('Mention a channel like: #welcome');
    const cfg = getGuildConfig(message.guild.id);
    cfg.welcomeChannelId = ch.id;
    await saveDB();
    return message.reply(`✅ Welcome channel set to ${ch}`);
  }

  if (cmd === 'setwelcomemsg') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const text = args.join(' ');
    if (!text) return message.reply('Provide a message. Use {user} and {server} placeholders.');
    const cfg = getGuildConfig(message.guild.id);
    cfg.welcomeMessage = text;
    await saveDB();
    return message.reply('✅ Welcome message updated.');
  }

  if (cmd === 'setwelcomeimage') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const cfg = getGuildConfig(message.guild.id);

    if (message.attachments.size > 0) {
      const url = message.attachments.first().url;
      try {
        const ext = path.extname(new URL(url).pathname) || '.png';
        const dest = path.join(dataDir, `${message.guild.id}-welcome${ext}`);
        const res = await fetch(url);
        if (!res.ok) return message.reply('Failed to download attachment.');
        const buffer = await res.buffer();
        await fs.writeFile(dest, buffer);
        cfg.welcomeImagePath = dest;
        await saveDB();
        return message.reply('✅ Saved welcome image from attachment.');
      } catch (err) {
        console.error(err);
        return message.reply('Error saving attachment.');
      }
    }

    const url = args[0];
    if (!url) return message.reply('Attach an image or provide an image URL.');
    try {
      const ext = path.extname(new URL(url).pathname) || '.png';
      const dest = path.join(dataDir, `${message.guild.id}-welcome${ext}`);
      const res = await fetch(url);
      if (!res.ok) return message.reply('Failed to download image URL.');
      const buffer = await res.buffer();
      await fs.writeFile(dest, buffer);
      cfg.welcomeImagePath = dest;
      await saveDB();
      return message.reply('✅ Downloaded and saved welcome image.');
    } catch (err) {
      console.error(err);
      return message.reply('Error downloading image URL.');
    }
  }

  if (cmd === 'setruleschannel') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const ch = message.mentions.channels.first();
    if (!ch) return message.reply('Mention a channel like: #rules');
    const cfg = getGuildConfig(message.guild.id);
    cfg.rulesChannelId = ch.id;
    await saveDB();
    return message.reply(`✅ Rules channel set to ${ch}`);
  }

  if (cmd === 'setrulesmsg') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const text = args.join(' ');
    if (!text) return message.reply('Provide the rules text.');
    const cfg = getGuildConfig(message.guild.id);
    cfg.rulesMessage = text;
    await saveDB();
    return message.reply('✅ Rules updated.');
  }

  if (cmd === 'rules') {
    const cfg = getGuildConfig(message.guild.id);
    const ch = message.guild.channels.cache.get(cfg.rulesChannelId) || message.channel;
    const embed = new EmbedBuilder().setTitle('📜 Server Rules').setColor('#ff0000').setDescription(cfg.rulesMessage);
    return ch.send({ embeds: [embed] });
  }

  if (cmd === 'setannouncechannel') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const ch = message.mentions.channels.first();
    if (!ch) return message.reply('Mention a channel like: #announcements');
    const cfg = getGuildConfig(message.guild.id);
    cfg.announceChannelId = ch.id;
    await saveDB();
    return message.reply(`✅ Announce channel set to ${ch}`);
  }

  if (cmd === 'announce') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const text = args.join(' ');
    if (!text) return message.reply('Provide the announcement text.');
    const cfg = getGuildConfig(message.guild.id);
    const ch = message.guild.channels.cache.get(cfg.announceChannelId);
    if (!ch) return message.reply('Announce channel not set. Use !setannouncechannel #channel');
    const embed = new EmbedBuilder().setTitle('📢 Server Update').setColor('#ff0000').setDescription(text).setTimestamp();
    return ch.send({ embeds: [embed] });
  }

  if (cmd === 'config') {
    const cfg = getGuildConfig(message.guild.id);
    const socialPreview = Object.entries(cfg.socialLinks)
      .filter(([_, link]) => link)
      .map(([p, l]) => `${p}: ${l}`)
      .join('\n') || 'None';
    const embed = new EmbedBuilder()
      .setTitle('Server Config')
      .setColor('#ff0000')
      .addFields(
        { name: 'Welcome Channel', value: cfg.welcomeChannelId ? `<#${cfg.welcomeChannelId}>` : 'Not set', inline: true },
        { name: 'Rules Channel', value: cfg.rulesChannelId ? `<#${cfg.rulesChannelId}>` : 'Not set', inline: true },
        { name: 'Announce Channel', value: cfg.announceChannelId ? `<#${cfg.announceChannelId}>` : 'Not set', inline: true },
        { name: 'Role Announce Channel', value: cfg.roleAnnounceChannelId ? `<#${cfg.roleAnnounceChannelId}>` : 'Not set', inline: true },
        { name: 'Auto Role', value: cfg.autoRoleId ? `<@&${cfg.autoRoleId}>` : 'Not set', inline: true },
        { name: 'Custom Role (.gg/ifeelredd)', value: cfg.customRoleId ? `<@&${cfg.customRoleId}>` : 'Not set', inline: true },
        { name: 'Twitter Username', value: cfg.twitterUsername || 'Not set', inline: true },
        { name: 'Spotify Artist ID', value: cfg.spotifyArtistId || 'Not set', inline: true },
        { name: 'Social Links', value: socialPreview.length > 1024 ? socialPreview.slice(0, 1000) + '...' : socialPreview },
        { name: 'Welcome Message', value: cfg.welcomeMessage ? (cfg.welcomeMessage.length > 1020 ? cfg.welcomeMessage.slice(0, 1000) + '...' : cfg.welcomeMessage) : 'None' },
        { name: 'Rules (preview)', value: cfg.rulesMessage ? (cfg.rulesMessage.length > 1020 ? cfg.rulesMessage.slice(0, 1000) + '...' : cfg.rulesMessage) : 'None' }
      );
    return message.channel.send({ embeds: [embed] });
  }

  if (cmd === 'testwelcome') {
    const cfg = getGuildConfig(message.guild.id);
    const channel = message.mentions.channels.first() || message.channel;
    const embed = new EmbedBuilder().setColor('#ff0000').setTitle(`👋 Welcome, ${message.author.username}!`);
    const text = cfg.welcomeMessage.replace('{user}', `<@${message.author.id}>`).replace('{username}', message.author.username).replace('{server}', message.guild.name);
    embed.setDescription(text);

    const files = [];
    if (cfg.welcomeImagePath && fsSync.existsSync(cfg.welcomeImagePath)) {
      const imageName = path.basename(cfg.welcomeImagePath);
      files.push(new AttachmentBuilder(cfg.welcomeImagePath, { name: imageName }));
      embed.setImage(`attachment://${imageName}`);
    }

    return channel.send({ embeds: [embed], files });
  }

  if (cmd === 'setautorole') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const role = message.mentions.roles.first();
    if (!role) return message.reply('Mention a role like: @Member');
    const cfg = getGuildConfig(message.guild.id);
    cfg.autoRoleId = role.id;
    await saveDB();
    return message.reply(`✅ Auto role set to ${role}`);
  }

  if (cmd === 'setcustomrole') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const role = message.mentions.roles.first();
    if (!role) return message.reply('Mention a role like: @ReddSupporter');
    const cfg = getGuildConfig(message.guild.id);
    cfg.customRoleId = role.id;
    await saveDB();
    return message.reply(`✅ Custom role for .gg/ifeelredd set to ${role}`);
  }

  if (cmd === 'giverole') {
    if (!hasManageRoles) return message.reply('You need Manage Roles permission.');
    const user = message.mentions.members.first();
    const role = message.mentions.roles.first();
    if (!user || !role) return message.reply('Mention a user and a role like: !giverole @User @Role');
    if (!message.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
      return message.reply('I need Manage Roles permission to assign roles.');
    }
    try {
      await user.roles.add(role);
      return message.reply(`✅ Gave ${role} to ${user}`);
    } catch (err) {
      console.error('Error assigning role:', err);
      return message.reply('Error assigning role. Ensure my role is above the target role.');
    }
  }

  if (cmd === 'createrole') {
    if (!hasManageRoles) return message.reply('You need Manage Roles permission.');
    const roleName = args[0];
    const color = args[1] || '#000000';
    if (!roleName) return message.reply('Provide a role name like: !createrole VIP #FF0000');
    if (!message.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
      return message.reply('I need Manage Roles permission to create roles.');
    }
    try {
      const role = await message.guild.roles.create({
        name: roleName,
        color: color.startsWith('#') ? color : `#${color}`,
        reason: `Created by ${message.author.tag} via !createrole`
      });
      return message.reply(`✅ Created role ${role}`);
    } catch (err) {
      console.error('Error creating role:', err);
      return message.reply('Error creating role. Ensure I have permission and the color is a valid hex (e.g., #FF0000).');
    }
  }

  if (cmd === 'settwitter') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const username = args[0];
    if (!username) return message.reply('Provide a Twitter username like: !settwitter elonmusk');
    const cfg = getGuildConfig(message.guild.id);
    cfg.twitterUsername = username;
    await saveDB();
    return message.reply(`✅ Twitter monitoring set to @${username}`);
  }

  if (cmd === 'setspotify') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const artistId = args[0];
    if (!artistId) return message.reply('Provide a Spotify artist ID like: !setspotify 4q3ewBCX7sLwd24euuV69X');
    const cfg = getGuildConfig(message.guild.id);
    cfg.spotifyArtistId = artistId;
    await saveDB();
    return message.reply(`✅ Spotify music drop monitoring set to artist ID ${artistId}`);
  }

  if (cmd === 'setsocial') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const platform = args[0]?.toLowerCase();
    const link = args.slice(1).join(' ');
    if (!platform || !link) return message.reply('Usage: !setsocial <platform> <link> (twitter, instagram, youtube, spotify, tiktok)');
    const validPlatforms = ['twitter', 'instagram', 'youtube', 'spotify', 'tiktok'];
    if (!validPlatforms.includes(platform)) return message.reply(`Invalid platform. Use: ${validPlatforms.join(', ')}`);
    const cfg = getGuildConfig(message.guild.id);
    if (!cfg.socialLinks) cfg.socialLinks = {};
    cfg.socialLinks[platform] = link;
    await saveDB();
    return message.reply(`✅ Set ${platform} link to ${link}`);
  }

  if (cmd === 'socials') {
    const cfg = getGuildConfig(message.guild.id);
    const links = cfg.socialLinks || {};
    const fields = Object.entries(links)
      .filter(([_, l]) => l)
      .map(([p, l]) => ({ name: p.charAt(0).toUpperCase() + p.slice(1), value: l, inline: true }));
    if (fields.length === 0) return message.reply('No social links configured. Use !setsocial to add them.');
    const embed = new EmbedBuilder()
      .setTitle('My Social Media')
      .setColor('#ff0000')
      .addFields(fields);
    return message.channel.send({ embeds: [embed] });
  }

  if (cmd === 'setroleannouncechannel') {
    if (!hasManage) return message.reply('You need Manage Server permission.');
    const ch = message.mentions.channels.first();
    if (!ch) return message.reply('Mention a channel like: #supporter-announce');
    const cfg = getGuildConfig(message.guild.id);
    cfg.roleAnnounceChannelId = ch.id;
    await saveDB();
    return message.reply(`✅ Role announce channel set to ${ch}`);
  }

  if (cmd === 'checkbio') {
    if (!hasManageRoles) return message.reply('You need Manage Roles permission.');
    const member = message.mentions.members.first();
    if (!member) return message.reply('Mention a user like: !checkbio @User');
    const cfg = getGuildConfig(message.guild.id);
    await checkUserBio(member, cfg);
    return message.reply(`✅ Checked bio/status for ${member.user.tag}`);
  }
});

(async () => {
  await ensureDirs();
  await loadDB();
  client.login(TOKEN);
})();