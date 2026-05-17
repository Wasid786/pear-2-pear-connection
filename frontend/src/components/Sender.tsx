import { useEffect, useRef, useState } from "react";

// ─────────────────────────────────────────────
// STUN SERVER
// ─────────────────────────────────────────────
// When two browsers want to talk directly to each other, they first
// need to figure out their public IP addresses (because they are
// usually hidden behind a router/NAT).
// A STUN server is a free helper on the internet that tells each
// browser "your public IP is X.X.X.X". Google provides one for free.
// Without this, WebRTC only works on the same machine (localhost).
const STUN_CONFIG = {
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

export function Sender() {

    // ─────────────────────────────────────────────
    // REFS  (like variables that survive re-renders)
    // ─────────────────────────────────────────────

    // socketRef holds our connection to the signaling server (index.ts).
    // The signaling server is just a middleman — it passes messages
    // between Sender and Receiver so they can set up the direct connection.
    const socketRef = useRef<WebSocket | null>(null);

    // pcRef holds the RTCPeerConnection — this is the object that
    // manages the actual peer-to-peer video stream between the two browsers.
    const pcRef = useRef<RTCPeerConnection | null>(null);

    // localStreamRef holds the camera stream from getUserMedia.
    // We keep it in a ref so we can stop the camera tracks on cleanup.
    const localStreamRef = useRef<MediaStream | null>(null);

    // localVideoRef is attached to the <video> element below so we can
    // show the sender a preview of their own camera.
    const localVideoRef = useRef<HTMLVideoElement>(null);

    // ─────────────────────────────────────────────
    // STATE  (values that update the UI when they change)
    // ─────────────────────────────────────────────

    // connectionState shows the current WebRTC status in the UI.
    const [connectionState, setConnectionState] = useState("idle");

    // isSending becomes true once the user clicks the button, so we
    // can disable the button and prevent a second stream being created.
    const [isSending, setIsSending] = useState(false);


    // ─────────────────────────────────────────────
    // STEP 1 — Connect to the signaling server when the component loads
    // ─────────────────────────────────────────────
    useEffect(() => {

        // Open a WebSocket connection to our signaling server (index.ts).
        const socket = new WebSocket("ws://localhost:8080");
        socketRef.current = socket;

        // When the connection opens, tell the server "I am the sender".
        // The server uses this to know who to forward messages to.
        socket.onopen = () => {
            console.log("Connected to signaling server");
            socket.send(JSON.stringify({ type: "sender" }));
        };

        // ── Cleanup when the component unmounts ──
        // This runs when the user navigates away from this page.
        return () => {
            console.log("Sender unmounting — cleaning up");

            // Close the WebSocket connection to the server.
            socket.close();

            // Close the peer-to-peer connection.
            pcRef.current?.close();

            // Stop all camera tracks so the browser releases the camera.
            // (This turns off the little green camera indicator light.)
            localStreamRef.current?.getTracks().forEach((track) => track.stop());
        };
    }, []); // Empty array = run once on mount, cleanup on unmount


    // ─────────────────────────────────────────────
    // STEP 2 — Start streaming when the user clicks the button
    // ─────────────────────────────────────────────
    async function startSendingVideo() {

        const socket = socketRef.current;

        // Safety check — make sure the socket is open before continuing.
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            alert("Not connected to the server yet. Please wait a moment and try again.");
            return;
        }

        // ── 2a. Ask the browser for camera access ──
        let stream: MediaStream;
        try {
            // getUserMedia pops up the "Allow camera?" prompt in the browser.
            // It returns a MediaStream object containing the video track.
            stream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: false, // Set to true if you also want to send audio
            });
        } catch (err) {
            // This is where "NotAllowedError: Permission denied" comes from.
            // It means the user blocked camera access, or the browser requires
            // https (except on localhost).
            if (err instanceof DOMException) {
                if (err.name === "NotAllowedError") {
                    alert("Camera permission denied.\n\nFix: Click the 🔒 lock in the address bar → set Camera to Allow → refresh.");
                } else if (err.name === "NotFoundError") {
                    alert("No camera found on this device.");
                } else {
                    alert(`Camera error: ${err.name} — ${err.message}`);
                }
            }
            return; // Stop here — can't stream without camera access
        }

        // Save the stream so we can stop it on cleanup.
        localStreamRef.current = stream;

        // Show the camera feed in the local preview <video> element.
        if (localVideoRef.current) {
            localVideoRef.current.srcObject = stream;
        }

        // ── 2b. Create the peer connection ──
        // RTCPeerConnection is the WebRTC object that handles sending
        // and receiving the video data directly between the two browsers.
        const pc = new RTCPeerConnection(STUN_CONFIG);
        pcRef.current = pc;

        // ── 2c. Watch the connection state ──
        // connectionState goes: new → connecting → connected (or failed).
        pc.onconnectionstatechange = () => {
            console.log("WebRTC connection state:", pc.connectionState);
            setConnectionState(pc.connectionState);
        };

        // ── 2d. Send ICE candidates to the receiver ──
        // ICE candidates are possible network paths between the two browsers
        // (e.g. "try connecting via IP 1.2.3.4 port 54321").
        // We forward each one to the receiver via the signaling server.
        pc.onicecandidate = (event) => {
            if (event.candidate) {
                console.log("Sending ICE candidate to receiver");
                socket.send(JSON.stringify({
                    type: "iceCandidate",
                    candidate: event.candidate,
                }));
            }
        };

        // ── 2e. Add our video track to the peer connection ──
        // This tells WebRTC "I want to send this video track to the other peer".
        // Adding a track automatically triggers onnegotiationneeded below.
        stream.getVideoTracks().forEach((track) => {
            pc.addTrack(track, stream);
        });

        // ── 2f. onnegotiationneeded — create and send the SDP offer ──
        // SDP (Session Description Protocol) is a text document that describes
        // what media we want to send (video codec, resolution, etc.).
        // The sender creates an "offer" and the receiver sends back an "answer".
        // This fires automatically right after we called addTrack above.
        pc.onnegotiationneeded = async () => {
            console.log("Creating SDP offer...");

            // Create the offer (describes what we want to send).
            const offer = await pc.createOffer();

            // Save it locally on our side.
            await pc.setLocalDescription(offer);

            // Send it to the receiver via the signaling server.
            socket.send(JSON.stringify({
                type: "createOffer",
                sdp: pc.localDescription,
            }));

            console.log("SDP offer sent to receiver");
        };

        // ── 2g. Listen for the receiver's answer and their ICE candidates ──
        socket.onmessage = async (event) => {
            const data = JSON.parse(event.data);

            if (data.type === "createAnswer") {
                // The receiver accepted our offer and sent back their SDP answer.
                // Apply it so both sides agree on the video format.
                console.log("Received SDP answer from receiver");
                await pc.setRemoteDescription(data.sdp);
            }

            else if (data.type === "iceCandidate") {
                // The receiver found a network path — add it to our list of
                // possible routes so WebRTC can pick the best one.
                console.log("Received ICE candidate from receiver");
                await pc.addIceCandidate(data.candidate);
            }
        };

        setIsSending(true);
    }


    // ─────────────────────────────────────────────
    // STATUS BADGE HELPER
    // ─────────────────────────────────────────────
    function getStatusDisplay() {
        switch (connectionState) {
            case "idle":         return { label: "Idle — press the button to start", color: "#888" };
            case "new":          return { label: "Setting up…",                       color: "#f0a500" };
            case "connecting":   return { label: "Connecting to receiver…",           color: "#f0a500" };
            case "connected":    return { label: "✅ Connected! Streaming video",      color: "#22c55e" };
            case "disconnected": return { label: "⚠️ Disconnected",                   color: "#f97316" };
            case "failed":       return { label: "❌ Connection failed",              color: "#ef4444" };
            case "closed":       return { label: "Connection closed",                 color: "#888"    };
            default:             return { label: connectionState,                     color: "#888"    };
        }
    }

    const status = getStatusDisplay();

    // ─────────────────────────────────────────────
    // UI
    // ─────────────────────────────────────────────
    return (
        <div style={{ fontFamily: "sans-serif", padding: "1.5rem" }}>
            <h2>📤 Sender</h2>

            {/* Status badge */}
            <p>Status: <strong style={{ color: status.color }}>{status.label}</strong></p>

            {/* Start button — disabled once streaming so user can't click twice */}
            <button
                onClick={startSendingVideo}
                disabled={isSending}
                style={{ padding: "0.5rem 1rem", fontSize: "1rem", cursor: isSending ? "not-allowed" : "pointer" }}
            >
                {isSending ? "Streaming…" : "▶ Start Sending Video"}
            </button>

            {/* Local camera preview — only the sender sees this */}
            <div style={{ marginTop: "1rem" }}>
                <p style={{ marginBottom: "0.25rem", color: "#555", fontSize: "0.85rem" }}>
                    Your camera preview (only you see this):
                </p>
                <video
                    ref={localVideoRef}
                    autoPlay      // Start playing immediately
                    playsInline   // Needed for iOS — prevents fullscreen
                    muted         // MUST be muted on the sender's side to avoid audio feedback
                    width={500}
                    style={{ background: "#000", display: "block" }}
                />
            </div>
        </div>
    );
}