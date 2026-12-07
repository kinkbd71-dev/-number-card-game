const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ২৫ থেকে ১০০ পর্যন্ত ১৬টি তাস (৫ ব্যবধানে)
const DECK = [25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100];

const rooms = {};

function shuffle(array) {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

io.on('connection', (socket) => {
    // নতুন রুম তৈরি
    socket.on('createRoom', ({ playerName, isTeamMode, vsBots }) => {
        const roomId = Math.floor(1000 + Math.random() * 9000).toString();
        rooms[roomId] = {
            id: roomId,
            isTeamMode,
            players: [{
                id: socket.id,
                name: playerName || 'Player 1',
                isBot: false,
                hand: [],
                tricks: 0,
                seat: 0
            }],
            table: [], // { seat, card }
            turn: 0,
            round: 1,
            started: false,
            revealing: false
        };

        socket.join(roomId);

        if (vsBots) {
            fillWithBots(roomId);
            startGame(roomId);
        } else {
            socket.emit('roomCreated', { roomId, players: rooms[roomId].players, isTeamMode });
        }
    });

    // রুমে যোগদান
    socket.on('joinRoom', ({ roomId, playerName }) => {
        const room = rooms[roomId];
        if (!room) return socket.emit('errorMsg', 'রুম খুঁজে পাওয়া যায়নি!');
        if (room.started) return socket.emit('errorMsg', 'গেম ইতিমধ্যে শুরু হয়ে গেছে!');
        if (room.players.length >= 4) return socket.emit('errorMsg', 'রুম পূর্ণ হয়ে গেছে!');

        const seat = room.players.length;
        room.players.push({
            id: socket.id,
            name: playerName || `Player ${seat + 1}`,
            isBot: false,
            hand: [],
            tricks: 0,
            seat
        });

        socket.join(roomId);
        io.to(roomId).emit('lobbyUpdate', { roomId, players: room.players, isTeamMode: room.isTeamMode });

        if (room.players.length === 4) {
            startGame(roomId);
        }
    });

    // হোস্ট চাইলে কম প্লেয়ার থাকলে বট নিয়ে খেলা শুরু করতে পারবে
    socket.on('startWithBots', ({ roomId }) => {
        const room = rooms[roomId];
        if (!room || room.started) return;
        fillWithBots(roomId);
        startGame(roomId);
    });

    // প্লেয়ার কার্ড চাললে
    socket.on('playCard', ({ roomId, card }) => {
        const room = rooms[roomId];
        if (!room || !room.started || room.revealing) return;

        const player = room.players.find(p => p.id === socket.id);
        if (!player || player.seat !== room.turn) return;
        if (!player.hand.includes(card)) return;

        executeMove(roomId, player.seat, card);
    });

    // আবার খেলার অনুরোধ
    socket.on('restartGame', ({ roomId }) => {
        const room = rooms[roomId];
        if (!room) return;
        startGame(roomId);
    });
});

function fillWithBots(roomId) {
    const room = rooms[roomId];
    const botNames = ['বট রবিন', 'বট সাকিব', 'বট তামিম'];
    while (room.players.length < 4) {
        const seat = room.players.length;
        room.players.push({
            id: `bot-${seat}-${Date.now()}`,
            name: botNames[seat - 1] || `Bot ${seat}`,
            isBot: true,
            hand: [],
            tricks: 0,
            seat
        });
    }
}

function startGame(roomId) {
    const room = rooms[roomId];
    const shuffled = shuffle(DECK);
    room.started = true;
    room.round = 1;
    room.table = [];
    room.revealing = false;

    let starterSeat = 0;

    room.players.forEach((p, idx) => {
        p.hand = shuffled.slice(idx * 4, (idx + 1) * 4).sort((a, b) => a - b);
        p.tricks = 0;
        // যার হাতে ২৫ থাকবে সে প্রথম চাল দেবে
        if (p.hand.includes(25)) {
            starterSeat = p.seat;
        }
    });

    room.turn = starterSeat;
    broadcastState(roomId, `খেলা শুরু! যার হাতে 25 আছে (${room.players[starterSeat].name}) সে প্রথম চাল দেবে।`);
    checkBotTurn(roomId);
}

function executeMove(roomId, seat, card) {
    const room = rooms[roomId];
    const player = room.players[seat];

    // হাত থেকে কার্ড বাদ দেওয়া ও টেবিলে রাখা
    player.hand = player.hand.filter(c => c !== card);
    room.table.push({ seat, card });

    // ৪ জনই চাল দিয়েছে কি না চেক করা
    if (room.table.length === 4) {
        room.revealing = true;
        // ৪ জন চাল দেওয়ার পর সবাইকে আসল কার্ড দেখানো হবে
        broadcastState(roomId, '৪ জনের চাল সম্পন্ন! কার্ড ওপেন হচ্ছে...', true);

        setTimeout(() => {
            // সবচেয়ে বড় সংখ্যার তাস খোঁজা
            let winnerPlay = room.table[0];
            for (let play of room.table) {
                if (play.card > winnerPlay.card) {
                    winnerPlay = play;
                }
            }

            const winner = room.players[winnerPlay.seat];
            winner.tricks += 1;
            room.table = [];
            room.revealing = false;
            room.turn = winner.seat;

            // ৪ রাউন্ড শেষ হলে গেম ওভার
            if (room.round >= 4) {
                room.started = false;
                const resultMsg = calculateFinalWinner(room);
                broadcastState(roomId, resultMsg, true, true);
            } else {
                room.round += 1;
                broadcastState(roomId, `এই হাত জিতেছেন ${winner.name} (${winnerPlay.card} দিয়ে)! এবার তার চাল।`);
                checkBotTurn(roomId);
            }
        }, 3000); // ৩ সেকেন্ড সবার কার্ড ওপেন থাকবে
    } else {
        room.turn = (room.turn + 1) % 4;
        broadcastState(roomId, `${room.players[room.turn].name}-এর চাল...`);
        checkBotTurn(roomId);
    }
}

function checkBotTurn(roomId) {
    const room = rooms[roomId];
    if (!room || !room.started || room.revealing) return;

    const currentPlayer = room.players[room.turn];
    if (currentPlayer && currentPlayer.isBot) {
        setTimeout(() => {
            if (!rooms[roomId] || !rooms[roomId].started) return;
            const hand = currentPlayer.hand;
            let chosenCard;

            // প্রথম চাল হলে এবং হাতে ২৫ থাকলে ২৫ চালবে
            if (room.round === 1 && room.table.length === 0 && hand.includes(25)) {
                chosenCard = 25;
            } else {
                // বট কিছুটা কৌশলী হয়ে মাঝারি বা বড় কার্ড চালবে
                chosenCard = hand[Math.floor(Math.random() * hand.length)];
            }
            executeMove(roomId, currentPlayer.seat, chosenCard);
        }, 1200);
    }
}

function calculateFinalWinner(room) {
    if (room.isTeamMode) {
        const teamAScore = room.players[0].tricks + room.players[2].tricks;
        const teamBScore = room.players[1].tricks + room.players[3].tricks;
        if (teamAScore > teamBScore) {
            return `🏆 টিম A (${room.players[0].name} ও ${room.players[2].name}) জিতেছে! (${teamAScore} - ${teamBScore})`;
        } else if (teamBScore > teamAScore) {
            return `🏆 টিম B (${room.players[1].name} ও ${room.players[3].name}) জিতেছে! (${teamBScore} - ${teamAScore})`;
        } else {
            return `🤝 দুই টিমের পয়েন্ট সমান (${teamAScore} - ${teamBScore})! ম্যাচ ড্র!`;
        }
    } else {
        const sorted = [...room.players].sort((a, b) => b.tricks - a.tricks);
        if (sorted[0].tricks === sorted[1].tricks) {
            return `🤝 একাধিক প্লেয়ারের পয়েন্ট সমান (${sorted[0].tricks} হাত)! খেলা ড্র!`;
        }
        return `🏆 চ্যাম্পিয়ন: ${sorted[0].name} (${sorted[0].tricks} হাত জিতেছেন)!`;
    }
}

function broadcastState(roomId, message, revealCards = false, gameOver = false) {
    const room = rooms[roomId];
    room.players.forEach(p => {
        if (!p.isBot) {
            // ৪ জন চাল দেওয়ার আগে নিজের কার্ড ছাড়া বাকিদের কার্ড '?' হিসেবে পাঠানো হবে
            const sanitizedTable = room.table.map(play => ({
                seat: play.seat,
                card: (revealCards || play.seat === p.seat) ? play.card : 'HIDDEN'
            }));

            io.to(p.id).emit('gameState', {
                roomId: room.id,
                isTeamMode: room.isTeamMode,
                mySeat: p.seat,
                myHand: p.hand,
                players: room.players.map(pl => ({
                    name: pl.name,
                    seat: pl.seat,
                    tricks: pl.tricks,
                    isBot: pl.isBot,
                    cardsLeft: pl.hand.length
                })),
                table: sanitizedTable,
                turn: room.turn,
                round: room.round,
                message,
                gameOver
            });
        }
    });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
