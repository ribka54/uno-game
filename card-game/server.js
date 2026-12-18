const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http);

app.use(express.static('public'));

const rooms = {};
const COLORS = ['red', 'blue', 'green', 'yellow'];

function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function createDeck() {
    const deck = [];
    for (const color of COLORS) {
        for (let n = 0; n <= 9; n++) deck.push({ color, num: n, action: null });
        for (const a of ['skip', 'reverse', 'draw2'])
            deck.push({ color, num: null, action: a });
    }
    for (let i = 0; i < 4; i++) deck.push({ color: 'wild', num: null, action: 'wild' });
    for (let i = 0; i < 4; i++) deck.push({ color: 'wild', num: null, action: 'draw4' });
    return shuffle(deck);
}

function createRoom(roomId) {
    return {
        id: roomId, players: [], deck: [], discard: [],
        currentTurn: 0, direction: 1, activeColor: 'red', started: false,
    };
}

function drawFromDeck(room) {
    if (room.deck.length === 0) {
        const top = room.discard.pop();
        room.deck = shuffle(room.discard);
        room.discard = [top];
    }
    return room.deck.pop();
}

function dealCards(room) {
    room.players.forEach(p => p.hand = []);
    for (let i = 0; i < 7; i++) room.players.forEach(p => p.hand.push(drawFromDeck(room)));
    let c, stash = [];
    do {
        c = drawFromDeck(room);
        if (c.color !== 'wild' && !c.action) break;
        stash.push(c);
    } while (room.deck.length);
    room.deck.push(...stash);
    room.discard.push(c);
    room.activeColor = c.color;
}

function topCard(room) { return room.discard[room.discard.length - 1]; }

function canPlay(card, top, active) {
    if (card.color === 'wild') return true;
    if (card.color === active) return true;
    if (top.color !== 'wild') {
        if (card.num != null && top.num != null && card.num === top.num) return true;
        if (card.action && card.action === top.action) return true;
    }
    return false;
}

function broadcastState(room) {
    room.players.forEach(p => {
        io.to(p.id).emit('state', {
            players: room.players.map(pl => ({ name: pl.name, handCount: pl.hand.length })),
            myHand: p.hand,
            topCard: topCard(room),
            activeColor: room.activeColor,
            currentTurn: room.currentTurn,
            myIndex: room.players.indexOf(p),
            deckCount: room.deck.length,
            direction: room.direction,
        });
    });
}

io.on('connection', (socket) => {
    let currentRoom = null;

    socket.on('join', ({ roomId, name }) => {
        if (!rooms[roomId]) rooms[roomId] = createRoom(roomId);
        const room = rooms[roomId];
        if (room.players.length >= 4) { socket.emit('error', 'Комната полна'); return; }
        if (room.started) { socket.emit('error', 'Игра уже началась'); return; }
        room.players.push({ id: socket.id, name, hand: [] });
        socket.join(roomId);
        currentRoom = room;
        io.to(roomId).emit('lobby', room.players.map(p => p.name));
        if (room.players.length >= 2) io.to(roomId).emit('canStart');
    });

    socket.on('start', () => {
        if (!currentRoom || currentRoom.players[0].id !== socket.id) return;
        if (currentRoom.players.length < 2) return;
        currentRoom.deck = createDeck();
        dealCards(currentRoom);
        currentRoom.started = true;
        broadcastState(currentRoom);
    });

    socket.on('play', (data) => {
        if (!currentRoom) return;
        const room = currentRoom, len = room.players.length;
        const player = room.players[room.currentTurn];
        if (!player || player.id !== socket.id) { socket.emit('error', 'Сейчас не твой ход'); return; }

        const card = player.hand[data.cardIndex];
        if (!card || !canPlay(card, topCard(room), room.activeColor)) {
            socket.emit('error', 'Эту карту нельзя сыграть'); return;
        }

        player.hand.splice(data.cardIndex, 1);
        room.discard.push(card);
        if (card.color === 'wild') {
            if (!COLORS.includes(data.newColor)) { socket.emit('error', 'Выбери цвет'); return; }
            room.activeColor = data.newColor;
        }

        if (player.hand.length === 0) {
            io.to(room.id).emit('gameOver', { winner: player.name });
            delete rooms[room.id];
            return;
        }

        let dir = room.direction, steps = 1;
        const nextIdx = (room.currentTurn + dir + len) % len;
        if (card.action === 'skip') steps = 2;
        else if (card.action === 'reverse') {
            room.direction *= -1; dir = room.direction;
            steps = (len === 2) ? 2 : 1;
        }
        else if (card.action === 'draw2') {
            for (let k = 0; k < 2; k++) room.players[nextIdx].hand.push(drawFromDeck(room));
            steps = 2;
        }
        else if (card.action === 'draw4') {
            for (let k = 0; k < 4; k++) room.players[nextIdx].hand.push(drawFromDeck(room));
            steps = 2;
        }

        room.currentTurn = (room.currentTurn + steps * dir + len * 10) % len;
        broadcastState(room);
    });

    socket.on('draw', () => {
        if (!currentRoom) return;
        const room = currentRoom, len = room.players.length;
        const player = room.players[room.currentTurn];
        if (!player || player.id !== socket.id) return;
        player.hand.push(drawFromDeck(room));
        room.currentTurn = (room.currentTurn + room.direction + len) % len;
        broadcastState(room);
    });

    socket.on('disconnect', () => {
        if (currentRoom) {
            currentRoom.players = currentRoom.players.filter(p => p.id !== socket.id);
            if (currentRoom.players.length === 0) delete rooms[currentRoom.id];
            else io.to(currentRoom.id).emit('lobby', currentRoom.players.map(p => p.name));
        }
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log('Сервер запущен на порту ' + PORT));