import { WebSocket, WebSocketServer } from "ws";
const wss = new WebSocketServer({ port: 8080 });
let senderSocket = null;
let receiverSocket = null;
wss.on("connection", (ws) => {
    ws.on("error", console.error);
    ws.on("message", (data) => {
        const message = JSON.parse(data.toString());
        console.log("Received message:", message.type);
        if (message.type === "sender") {
            senderSocket = ws;
            console.log("Sender connected");
        }
        else if (message.type === "receiver") {
            receiverSocket = ws;
            console.log("Receiver connected");
        }
        else if (message.type === "createOffer") {
            if (ws !== senderSocket)
                return;
            receiverSocket?.send(JSON.stringify({
                type: "createOffer",
                sdp: message.sdp
            }));
        }
        else if (message.type === "createAnswer") {
            if (ws !== receiverSocket)
                return;
            senderSocket?.send(JSON.stringify({
                type: "createAnswer",
                sdp: message.sdp
            }));
        }
        else if (message.type === "iceCandidate") {
            if (ws === senderSocket) {
                receiverSocket?.send(JSON.stringify({
                    type: "iceCandidate",
                    candidate: message.candidate
                }));
            }
            else if (ws === receiverSocket) {
                senderSocket?.send(JSON.stringify({
                    type: "iceCandidate",
                    candidate: message.candidate
                }));
            }
        }
    });
    // Clean up references when a socket disconnects
    ws.on("close", () => {
        if (ws === senderSocket) {
            console.log("Sender disconnected");
            senderSocket = null;
        }
        else if (ws === receiverSocket) {
            console.log("Receiver disconnected");
            receiverSocket = null;
        }
    });
    ws.send(JSON.stringify({ type: "connected" }));
});
console.log("WebSocket signaling server running on ws://localhost:8080");
//# sourceMappingURL=index.js.map