import { useEffect, useRef, useState } from "react";

// ─────────────────────────────────────────────
// STUN SERVER
// ─────────────────────────────────────────────
// Same STUN config as the Sender — both sides need it so they can
// discover their public IPs and find a direct network path to each other.
const STUN_CONFIG = {
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

export function Receiver() {

    // ─────────────────────────────────────────────
    // REFS
    // ─────────────────────────────────────────────

    // videoRef is attached to the <video> element so we can set its
    // srcObject to the incoming stream when it arrives.
    const videoRef = useRef<HTMLVideoElement>(null);

    // pcRef holds the RTCPeerConnection so it survives re-renders and
    // is accessible inside the socket.onmessage callback.
    const pcRef = useRef<RTCPeerConnection | null>(null);

    // ─────────────────────────────────────────────
    // STATE
    // ─────────────────────────────────────────────

    // connectionState tracks where we are in the WebRTC handshake.
    const [connectionState, setConnectionState] = useState("idle");

    // hasStream becomes true the moment the first video frame arrives,
    // so we can hide the "waiting…" placeholder.
    const [hasStream, setHasStream] = useState(false);


    // ─────────────────────────────────────────────
    // STEP 1 — Connect to the signaling server when the component loads
    // ─────────────────────────────────────────────
    useEffect(() => {

        // Open a WebSocket connection to the same signaling server.
        const socket = new WebSocket("ws://localhost:8080");

        // Tell the server "I am the receiver" so it knows where to
        // forward the sender's offer and ICE candidates.
        socket.onopen = () => {
            console.log("Receiver connected to signaling server");
            socket.send(JSON.stringify({ type: "receiver" }));
        };

        // ─────────────────────────────────────────────
        // STEP 2 — React to messages from the signaling server
        // ─────────────────────────────────────────────
        // The server forwards two kinds of messages to us:
        //   • "createOffer"   — the sender wants to start a stream
        //   • "iceCandidate"  — a possible network path from the sender
        socket.onmessage = async (event) => {
            const message = JSON.parse(event.data);

            // ── 2a. Sender sent us their SDP offer ──
            if (message.type === "createOffer") {
                console.log("Received SDP offer from sender");

                // Create our peer connection (with STUN so we can find our IP).
                const pc = new RTCPeerConnection(STUN_CONFIG);
                pcRef.current = pc;

                // Track connection state changes for UI feedback.
                pc.onconnectionstatechange = () => {
                    console.log("WebRTC connection state:", pc.connectionState);
                    setConnectionState(pc.connectionState);
                };

                // ── 2b. Forward our ICE candidates to the sender ──
                // As WebRTC discovers network paths on our side, send each
                // one back to the sender via the signaling server.
                pc.onicecandidate = (event) => {
                    if (event.candidate) {
                        console.log("Sending ICE candidate to sender");
                        socket.send(JSON.stringify({
                            type: "iceCandidate",
                            candidate: event.candidate,
                        }));
                    }
                };

                // ── 2c. ontrack — incoming video stream arrives here ──
                // This fires when the sender's video data starts flowing in.
                // event.streams[0] is the MediaStream containing the video track.
                pc.ontrack = (event) => {
                    console.log("Video stream received from sender!");
                    if (videoRef.current) {
                        videoRef.current.srcObject = event.streams[0];
                        setHasStream(true); // Hide the "waiting…" placeholder
                    }
                };

                // ── 2d. Apply the sender's offer ──
                // The offer is an SDP document describing what the sender wants
                // to send (codec, resolution, etc.). We save it as the "remote"
                // description on our side.
                await pc.setRemoteDescription(message.sdp);

                // ── 2e. Create and send our answer ──
                // The answer is our SDP document saying "yes, I accept those terms".
                // We save it locally then send it back to the sender.
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);

                socket.send(JSON.stringify({
                    type: "createAnswer",
                    sdp: pc.localDescription,
                }));

                console.log("SDP answer sent to sender");
            }

            // ── 2f. Sender sent us an ICE candidate ──
            else if (message.type === "iceCandidate") {
                // Add the sender's network path candidate so WebRTC can
                // try it when looking for the best route between the two browsers.
                // We guard with pcRef.current because the peer connection might
                // not be created yet if this message arrives very early.
                if (pcRef.current) {
                    console.log("Received ICE candidate from sender");
                    await pcRef.current.addIceCandidate(message.candidate);
                }
            }
        };

        // ── Cleanup when the component unmounts ──
        return () => {
            console.log("Receiver unmounting — cleaning up");
            socket.close();
            pcRef.current?.close();
        };
    }, []); // Empty array = run once on mount, cleanup on unmount


    // ─────────────────────────────────────────────
    // STATUS BADGE HELPER
    // ─────────────────────────────────────────────
    function getStatusDisplay() {
        switch (connectionState) {
            case "idle":         return { label: "Waiting for sender to start…",  color: "#888" };
            case "new":          return { label: "Setting up…",                    color: "#f0a500" };
            case "connecting":   return { label: "Connecting to sender…",          color: "#f0a500" };
            case "connected":    return { label: "Connected! Receiving video",   color: "#22c55e" };
            case "disconnected": return { label: "Disconnected",                color: "#f97316" };
            case "failed":       return { label: "Connection failed",           color: "#ef4444" };
            case "closed":       return { label: "Connection closed",              color: "#888"    };
            default:             return { label: connectionState,                  color: "#888"    };
        }
    }

    const status = getStatusDisplay();

    // ─────────────────────────────────────────────
    // UI
    // ─────────────────────────────────────────────
    return (
        <div style={{ fontFamily: "sans-serif", padding: "1.5rem" }}>
            <h2>📥 Receiver</h2>

            {/* Status badge */}
            <p>Status: <strong style={{ color: status.color }}>{status.label}</strong></p>

            {/* Placeholder shown before the stream arrives */}
            {!hasStream && (
                <p style={{ color: "#888", fontSize: "0.9rem" }}>
                    No video yet — waiting for the sender to click "Start Sending Video"…
                </p>
            )}

            {/*
                The <video> element that will play the incoming stream.

                autoPlay    — start playing as soon as data arrives (no play button needed)
                playsInline — required on iOS to prevent the video going fullscreen
                NO muted    — we WANT to hear the sender's audio if they enable it
                NO controls — this is a live stream, seeking/pausing doesn't apply
            */}
            <video
                ref={videoRef}
                autoPlay
                playsInline
                width={500}
                style={{ background: "#000", display: "block", marginTop: "0.5rem" }}
            />
        </div>
    );
}