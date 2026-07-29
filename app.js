// Initial Ledger & UI State
let state = {
    minor: {
        id: "minor_01",
        holderName: "Alex",
        balance: 500.00,       // Starting balance: ₹500.00
        dailyLimit: 200.00,    // Daily spending limit: ₹200.00
        spentToday: 0.00,      // Total spent today: ₹0.00
        pin: "4321",           // Default 4-digit PIN
        biometricEnabled: true // Biometric touch zone toggle
    },
    merchant: {
        balance: 0.00          // Accumulated merchant balance
    },
    currentTransaction: {
        amount: 0.00,
        status: "idle",        // 'idle' | 'scanning' | 'verifying' | 'processing' | 'success' | 'failed'
        errorReason: "",       // 'INCORRECT_PIN' | 'LIMIT_EXCEEDED' | 'INSUFFICIENT_FUNDS'
        authMethod: null,      // 'pin' | 'biometric'
        pinBuffer: ""          // Tracks typed digits during auth
    },
    transactions: []           // Recorded history of transactions
};

// Global variables for scanner media stream
let videoStream = null;
let scanIntervalId = null;
let biometricHoldTimeout = null;
let biometricProgressInterval = null;

// Initialize on page load
window.addEventListener('DOMContentLoaded', () => {
    generateCardQR();
    initPOSKeypad();
    initParentControls();
    initBiometricSensor();
    updateUI();
    
    // Quick scan events
    document.getElementById('simulate-scan-trigger').addEventListener('click', triggerSimulatedScan);
    document.getElementById('btn-scan-sim').addEventListener('click', triggerSimulatedScan);
    
    // Merchant actions
    document.getElementById('btn-merchant-charge').addEventListener('click', startScanningFlow);
    document.getElementById('btn-scan-cancel').addEventListener('click', cancelScanningFlow);
    document.getElementById('btn-auth-cancel').addEventListener('click', cancelTransaction);
    document.getElementById('btn-receipt-dismiss').addEventListener('click', resetPOS);
});

// 1. QR Code Generator (Kid's Physical Card)
function generateCardQR() {
    const canvas = document.getElementById('card-qr-canvas');
    const qrData = JSON.stringify({
        minorId: state.minor.id,
        holderName: state.minor.holderName,
        secretToken: "piggypay_token_99342"
    });
    
    // QRCode library loaded via CDN in index.html
    if (typeof QRCode !== 'undefined') {
        QRCode.toCanvas(canvas, qrData, {
            margin: 1,
            scale: 4,
            color: {
                dark: '#1a1528',
                light: '#ffffff'
            }
        }, function (error) {
            if (error) console.error("Error generating QR code:", error);
        });
    } else {
        // Fallback placeholder text if CDN is blocked
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#1a1528';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#ffffff';
        ctx.font = '10px Outfit';
        ctx.fillText('QR ACTIVE', 10, 35);
    }
}

// 2. POS Keypad Controller
function initPOSKeypad() {
    const keypadButtons = document.querySelectorAll('.keypad-btn');
    const chargeValDisplay = document.getElementById('pos-charge-amount');
    let inputStr = "0";

    keypadButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-key');
            
            if (key === 'clear') {
                inputStr = "0";
            } else if (key === 'dot') {
                if (!inputStr.includes('.')) {
                    inputStr += ".";
                }
            } else {
                // Digit inputs
                if (inputStr === "0") {
                    inputStr = key;
                } else {
                    // Limit length and decimals
                    const parts = inputStr.split('.');
                    if (parts.length > 1 && parts[1].length >= 2) {
                        // Max 2 decimals, ignore input
                        return;
                    }
                    if (inputStr.replace('.', '').length < 6) { // limit digits
                        inputStr += key;
                    }
                }
            }
            
            // Format for display
            let displayVal = parseFloat(inputStr || "0").toFixed(2);
            // If it ends with dot, show the dot
            if (inputStr.endsWith('.')) {
                chargeValDisplay.textContent = parseFloat(inputStr).toFixed(0) + ".";
            } else if (inputStr.includes('.') && inputStr.split('.')[1].length === 1) {
                chargeValDisplay.textContent = parseFloat(inputStr).toFixed(1);
            } else {
                chargeValDisplay.textContent = parseFloat(inputStr).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            }
            
            state.currentTransaction.amount = parseFloat(inputStr);
        });
    });
}

// 3. Scan & Transaction Flow State Machine
function startScanningFlow() {
    if (state.currentTransaction.amount <= 0) {
        alert("Please enter a charge amount greater than ₹0.00");
        return;
    }
    
    transitionState("scanning");
    startWebcam();
}

function cancelScanningFlow() {
    stopWebcam();
    transitionState("idle");
}

function startWebcam() {
    const video = document.getElementById('scanner-video');
    const deniedMsg = document.getElementById('camera-denied-message');
    deniedMsg.style.display = 'none';
    video.style.display = 'block';
    
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } })
            .then(stream => {
                videoStream = stream;
                video.srcObject = stream;
                video.setAttribute("playsinline", true); // required for iOS
                video.play();
                scanIntervalId = setInterval(scanFrame, 250);
            })
            .catch(err => {
                console.warn("Webcam access denied or unavailable:", err);
                showCameraDenied();
            });
    } else {
        showCameraDenied();
    }
}

function showCameraDenied() {
    const video = document.getElementById('scanner-video');
    const deniedMsg = document.getElementById('camera-denied-message');
    video.style.display = 'none';
    deniedMsg.style.display = 'flex';
}

function stopWebcam() {
    if (videoStream) {
        videoStream.getTracks().forEach(track => track.stop());
        videoStream = null;
    }
    if (scanIntervalId) {
        clearInterval(scanIntervalId);
        scanIntervalId = null;
    }
}

function scanFrame() {
    const video = document.getElementById('scanner-video');
    const canvas = document.getElementById('scanner-canvas');
    if (!video || video.readyState !== video.HAVE_ENOUGH_DATA) return;
    
    const ctx = canvas.getContext('2d');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: "dontInvert",
    });
    
    if (code) {
        try {
            const data = JSON.parse(code.data);
            if (data.minorId === state.minor.id) {
                stopWebcam();
                proceedToVerification();
            }
        } catch (e) {
            // QR is not a valid JSON structure or doesn't belong to this kid, ignore
        }
    }
}

// Simulated scan bypasses webcam check
function triggerSimulatedScan() {
    if (state.currentTransaction.status !== "scanning" && state.currentTransaction.status !== "idle") {
        return; // Only allow when in scan mode or idle
    }
    
    if (state.currentTransaction.status === "idle") {
        if (state.currentTransaction.amount <= 0) {
            alert("Please enter a charge amount first.");
            return;
        }
    }
    
    stopWebcam();
    proceedToVerification();
}

function proceedToVerification() {
    transitionState("verifying");
    
    // Clear any previous PIN entry buffer
    state.currentTransaction.pinBuffer = "";
    updatePinDots();
    document.getElementById('auth-pin-error-msg').style.visibility = 'hidden';
    
    // Update labels in bottom sheet
    document.getElementById('auth-display-amount').textContent = `₹${state.currentTransaction.amount.toFixed(2)}`;
    document.getElementById('auth-display-kid').textContent = state.minor.holderName;
    
    // Adjust Auth Sheet content dynamically based on parent biometric toggle
    const biometricSection = document.getElementById('auth-method-biometric');
    const dividerSection = document.getElementById('auth-biometric-divider');
    if (state.minor.biometricEnabled) {
        biometricSection.style.display = 'flex';
        dividerSection.style.display = 'flex';
    } else {
        biometricSection.style.display = 'none';
        dividerSection.style.display = 'none';
    }
}

// PIN Buttons input
document.querySelectorAll('.pin-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-pin');
        let buffer = state.currentTransaction.pinBuffer;
        
        if (val === 'clear') {
            state.currentTransaction.pinBuffer = "";
        } else if (val === 'backspace') {
            state.currentTransaction.pinBuffer = buffer.substring(0, buffer.length - 1);
        } else {
            if (buffer.length < 4) {
                state.currentTransaction.pinBuffer += val;
            }
        }
        
        updatePinDots();
        
        // When 4 digits are entered, process authorization
        if (state.currentTransaction.pinBuffer.length === 4) {
            processAuthorization("pin");
        }
    });
});

function updatePinDots() {
    const dots = document.querySelectorAll('.pin-dot');
    const len = state.currentTransaction.pinBuffer.length;
    dots.forEach((dot, idx) => {
        if (idx < len) {
            dot.classList.add('filled');
        } else {
            dot.classList.remove('filled');
        }
    });
}

// Biometric Hold Processing
function initBiometricSensor() {
    const sensor = document.getElementById('fingerprint-sensor-button');
    
    // Support mouse and touch events
    sensor.addEventListener('mousedown', startBiometricHold);
    sensor.addEventListener('mouseup', cancelBiometricHold);
    sensor.addEventListener('mouseleave', cancelBiometricHold);
    
    sensor.addEventListener('touchstart', (e) => {
        e.preventDefault();
        startBiometricHold();
    });
    sensor.addEventListener('touchend', cancelBiometricHold);
    sensor.addEventListener('touchcancel', cancelBiometricHold);
}

function startBiometricHold() {
    if (!state.minor.biometricEnabled) return;
    
    const sensor = document.getElementById('fingerprint-sensor-button');
    const progressBar = document.getElementById('biometric-progress-bar');
    
    sensor.classList.add('scanning');
    progressBar.style.opacity = '1';
    
    let progress = 0;
    const holdDuration = 1500; // 1.5 seconds
    const intervalTime = 30;   // Update every 30ms
    const step = (intervalTime / holdDuration) * 360;
    
    biometricProgressInterval = setInterval(() => {
        progress += (intervalTime / holdDuration) * 100;
        let deg = (progress / 100) * 360;
        
        // Visual circular progress bar via clip-path
        if (deg <= 180) {
            progressBar.style.clipPath = `polygon(50% 50%, 50% 0%, ${50 + 50 * Math.tan(deg * Math.PI / 180)}% 0%, 100% 50%, 100% 100%, 0% 100%, 0% 0%)`;
        } else {
            progressBar.style.clipPath = `polygon(50% 50%, 50% 0%, 100% 0%, 100% 100%, 0% 100%, 0% ${50 + 50 * Math.tan((deg - 180) * Math.PI / 180)}%, 50% 50%)`;
        }
        
        // Standard polygon estimation for circular wrapping
        progressBar.style.clipPath = getCircularClipPath(deg);
    }, intervalTime);
    
    biometricHoldTimeout = setTimeout(() => {
        cleanupBiometricHold();
        processAuthorization("biometric");
    }, holdDuration);
}

// Generate clip path coordinates mapping a degree progress circle
function getCircularClipPath(deg) {
    let points = ['50% 50%', '50% 0%'];
    if (deg >= 45) points.push('100% 0%');
    if (deg >= 135) points.push('100% 100%');
    if (deg >= 225) points.push('0% 100%');
    if (deg >= 315) points.push('0% 0%');
    
    // Calculate current outer point
    let radians = (deg - 90) * Math.PI / 180;
    let x = 50 + 50 * Math.cos(radians);
    let y = 50 + 50 * Math.sin(radians);
    points.push(`${x}% ${y}%`);
    
    return `polygon(${points.join(', ')})`;
}

function cancelBiometricHold() {
    cleanupBiometricHold();
}

function cleanupBiometricHold() {
    const sensor = document.getElementById('fingerprint-sensor-button');
    const progressBar = document.getElementById('biometric-progress-bar');
    
    sensor.classList.remove('scanning');
    progressBar.style.opacity = '0';
    progressBar.style.clipPath = 'none';
    
    if (biometricHoldTimeout) {
        clearTimeout(biometricHoldTimeout);
        biometricHoldTimeout = null;
    }
    if (biometricProgressInterval) {
        clearInterval(biometricProgressInterval);
        biometricProgressInterval = null;
    }
}

function cancelTransaction() {
    transitionState("idle");
}

// 4. Ledger Transaction Processing Engine
function processAuthorization(method) {
    state.currentTransaction.authMethod = method;
    transitionState("processing");
    
    // Mock network lag (1.5 seconds)
    setTimeout(() => {
        executeBankValidation(method);
    }, 1500);
}

function executeBankValidation(method) {
    const amount = state.currentTransaction.amount;
    const minor = state.minor;
    
    // Rule 1: Credentials / Verification Match
    if (method === "pin") {
        if (state.currentTransaction.pinBuffer !== minor.pin) {
            // Wrong PIN - keep verifying, show error
            transitionState("verifying");
            const errorMsg = document.getElementById('auth-pin-error-msg');
            errorMsg.textContent = "Wrong PIN code. Please try again.";
            errorMsg.style.visibility = 'visible';
            state.currentTransaction.pinBuffer = "";
            updatePinDots();
            
            // Record failure to audit log
            logTransaction("Merchant POS", amount, "failed", "Incorrect PIN entered");
            return;
        }
    }
    
    // Rule 2: Balance Check
    if (amount > minor.balance) {
        // Declined due to insufficient funds
        finalizeTransaction(false, "INSUFFICIENT_FUNDS");
        return;
    }
    
    // Rule 3: Limit Check
    if (minor.spentToday + amount > minor.dailyLimit) {
        // Declined due to daily limit exceeded
        finalizeTransaction(false, "LIMIT_EXCEEDED");
        return;
    }
    
    // If all rules pass, settle ledger accounts
    minor.balance -= amount;
    minor.spentToday += amount;
    state.merchant.balance += amount;
    
    finalizeTransaction(true);
}

function finalizeTransaction(approved, declineReason = "") {
    const tx = state.currentTransaction;
    const amount = tx.amount;
    const timestamp = new Date();
    
    const txId = "TXN-" + Math.floor(10000 + Math.random() * 90000) + "-" + timestamp.getSeconds();
    
    if (approved) {
        tx.status = "success";
        logTransaction("Star Bakery", amount, "success", `Authorized via ${tx.authMethod === "pin" ? "PIN" : "Fingerprint"}`);
    } else {
        tx.status = "failed";
        tx.errorReason = declineReason;
        
        let desc = "Declined: Unknown error";
        if (declineReason === "INSUFFICIENT_FUNDS") desc = "Declined: Insufficient Funds";
        if (declineReason === "LIMIT_EXCEEDED") desc = "Declined: Daily Limit Exceeded";
        
        logTransaction("Star Bakery", amount, "failed", desc);
    }
    
    renderReceipt(approved, declineReason, txId, timestamp);
    updateUI();
    transitionState("receipt");
}

function renderReceipt(approved, declineReason, txId, timestamp) {
    const statusIcon = document.getElementById('receipt-status-icon');
    const statusTitle = document.getElementById('receipt-status-title');
    const dateField = document.getElementById('receipt-date');
    const methodField = document.getElementById('receipt-auth-method');
    const refField = document.getElementById('receipt-ref-id');
    const amountField = document.getElementById('receipt-amount');
    const ledgerMsg = document.getElementById('receipt-ledger-message');
    const paper = document.getElementById('receipt-paper');
    
    // Format timestamp
    const timeStr = timestamp.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + " - " + timestamp.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    dateField.textContent = timeStr;
    
    amountField.textContent = `₹${state.currentTransaction.amount.toFixed(2)}`;
    refField.textContent = txId;
    methodField.textContent = state.currentTransaction.authMethod === "pin" ? "PIN Pad Input" : "Biometric Scan";
    
    if (approved) {
        paper.style.borderTop = "4px solid var(--success)";
        statusIcon.textContent = "✓";
        statusIcon.className = "receipt-success-icon";
        statusTitle.textContent = "Payment Approved";
        statusTitle.style.color = "var(--success)";
        ledgerMsg.textContent = `Remaining Balance: ₹${state.minor.balance.toFixed(2)}`;
        ledgerMsg.style.color = "#4b5563";
        ledgerMsg.style.background = "#f3f4f6";
    } else {
        paper.style.borderTop = "4px solid var(--danger)";
        statusIcon.textContent = "✗";
        statusIcon.className = "receipt-success-icon declined";
        statusTitle.textContent = "Payment Declined";
        statusTitle.style.color = "var(--danger)";
        
        let errMsg = "Transaction Blocked";
        if (declineReason === "INSUFFICIENT_FUNDS") errMsg = "Error: Insufficient minor balance";
        if (declineReason === "LIMIT_EXCEEDED") errMsg = "Error: Daily spending limit exceeded";
        
        ledgerMsg.textContent = errMsg;
        ledgerMsg.style.color = "var(--danger)";
        ledgerMsg.style.background = "rgba(239, 68, 68, 0.08)";
    }
}

function resetPOS() {
    // Reset amount
    state.currentTransaction.amount = 0.00;
    state.currentTransaction.status = "idle";
    document.getElementById('pos-charge-amount').textContent = "0.00";
    
    // Clear clear keypad state string buffer
    transitionState("idle");
}

// Helper to toggle screens on the merchant terminal shell
function transitionState(targetStatus) {
    state.currentTransaction.status = targetStatus;
    
    const screens = {
        idle: 'pos-screen-keypad',
        scanning: 'pos-screen-scanning',
        verifying: 'pos-screen-verifying',
        processing: 'pos-screen-processing',
        receipt: 'pos-screen-receipt'
    };
    
    // Hide all POS screens, activate matching one
    Object.keys(screens).forEach(key => {
        const screen = document.getElementById(screens[key]);
        if (key === targetStatus) {
            screen.classList.add('active');
        } else {
            screen.classList.remove('active');
        }
    });
}

// 5. Parent dashboard controllers
function initParentControls() {
    // Top-up buttons
    document.querySelectorAll('.btn-quick-topup').forEach(btn => {
        btn.addEventListener('click', () => {
            const amt = parseFloat(btn.getAttribute('data-amt'));
            document.getElementById('topup-amount').value = amt.toFixed(2);
        });
    });
    
    document.getElementById('btn-parent-topup').addEventListener('click', () => {
        const input = document.getElementById('topup-amount');
        const val = parseFloat(input.value);
        if (isNaN(val) || val <= 0) {
            alert("Please enter a valid deposit amount.");
            return;
        }
        
        state.minor.balance += val;
        input.value = "";
        
        logTransaction("Parent Top-Up", val, "success", "Deposited via parent dashboard");
        updateUI();
    });
    
    // Spend Limit Slider
    const slider = document.getElementById('limit-slider');
    slider.addEventListener('input', () => {
        const val = parseFloat(slider.value);
        state.minor.dailyLimit = val;
        updateUI();
    });

    // Spend Limit Adjust Buttons
    document.getElementById('btn-limit-decrease').addEventListener('click', () => {
        let currentLimit = state.minor.dailyLimit;
        let newLimit = Math.max(0, currentLimit - 10);
        state.minor.dailyLimit = newLimit;
        slider.value = newLimit;
        updateUI();
    });

    document.getElementById('btn-limit-increase').addEventListener('click', () => {
        let currentLimit = state.minor.dailyLimit;
        let newLimit = Math.min(1000, currentLimit + 10);
        state.minor.dailyLimit = newLimit;
        slider.value = newLimit;
        updateUI();
    });
    
    // Biometric Toggle Switch
    const bioToggle = document.getElementById('toggle-biometrics');
    bioToggle.addEventListener('change', () => {
        state.minor.biometricEnabled = bioToggle.checked;
        logTransaction("Parent Config", 0, "success", `Biometrics ${bioToggle.checked ? 'Enabled' : 'Disabled'}`);
    });
    
    // PIN Editing Panel
    const editBtn = document.getElementById('btn-edit-pin');
    const saveBtn = document.getElementById('btn-save-pin');
    const pinInput = document.getElementById('parent-pin-input');
    const toggleVisibleBtn = document.getElementById('btn-toggle-pin-visibility');
    
    editBtn.addEventListener('click', () => {
        pinInput.removeAttribute('readonly');
        pinInput.type = "text";
        pinInput.focus();
        editBtn.style.display = 'none';
        saveBtn.style.display = 'block';
    });
    
    saveBtn.addEventListener('click', () => {
        const newPin = pinInput.value.trim();
        if (newPin.length !== 4 || isNaN(parseInt(newPin))) {
            alert("PIN must be exactly 4 digits.");
            return;
        }
        
        state.minor.pin = newPin;
        pinInput.setAttribute('readonly', true);
        pinInput.type = "password";
        
        editBtn.style.display = 'block';
        saveBtn.style.display = 'none';
        
        logTransaction("Parent Config", 0, "success", `PIN updated successfully`);
        updateUI();
    });
    
    toggleVisibleBtn.addEventListener('click', () => {
        if (pinInput.type === "password") {
            pinInput.type = "text";
            toggleVisibleBtn.textContent = "Hide";
        } else {
            pinInput.type = "password";
            toggleVisibleBtn.textContent = "View";
        }
    });
    
    // Profile photo upload
    const avatarInput = document.getElementById('avatar-file-input');
    const avatarDisplay = document.getElementById('parent-avatar-display');
    if (avatarInput) {
        avatarInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) {
                const reader = new FileReader();
                reader.onload = (event) => {
                    const base64 = event.target.result;
                    state.minor.profilePhoto = base64;
                    avatarDisplay.innerHTML = `<img src="${base64}" style="width:100%; height:100%; border-radius:50%; object-fit:cover;">`;
                    logTransaction("Parent Config", 0, "success", "Profile photo updated");
                };
                reader.readAsDataURL(file);
            }
        });
    }

    // Clear history
    document.getElementById('btn-clear-history').addEventListener('click', () => {
        state.transactions = [];
        updateUI();
    });
}

// Helper to push record events into history array
function logTransaction(merchantName, amount, status, description) {
    const time = new Date();
    state.transactions.unshift({
        merchantName,
        amount,
        status,
        description,
        time: time.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    });
}

// 6. UI Sync Engine
function updateUI() {
    // Minor Balance & limit headers
    document.getElementById('parent-balance-display').textContent = `₹${state.minor.balance.toFixed(2)}`;
    document.getElementById('parent-limit-display').textContent = `₹${state.minor.dailyLimit.toFixed(2)}`;
    
    // Card Holder
    document.getElementById('card-holder-name').textContent = state.minor.holderName;
    
    // Slider values
    document.getElementById('limit-slider-value').textContent = `₹${state.minor.dailyLimit.toFixed(2)}`;
    document.getElementById('limit-slider').value = state.minor.dailyLimit;
    
    // Spend progress display
    const spent = state.minor.spentToday;
    const limit = state.minor.dailyLimit;
    const remaining = Math.max(0, limit - spent);
    const progressPercent = limit > 0 ? Math.min(100, (spent / limit) * 100) : 0;
    
    const progressBar = document.getElementById('spend-progress-bar');
    const progressText = document.getElementById('spend-progress-text');
    
    progressBar.style.width = `${progressPercent}%`;
    
    // Color thresholds for progress bar
    if (progressPercent >= 100) {
        progressBar.style.background = 'var(--danger)';
    } else if (progressPercent >= 75) {
        progressBar.style.background = 'linear-gradient(90deg, var(--primary) 0%, var(--danger) 100%)';
    } else {
        progressBar.style.background = 'linear-gradient(90deg, var(--primary) 0%, var(--accent) 100%)';
    }
    
    progressText.textContent = `Spent today: ₹${spent.toFixed(2)} / ₹${limit.toFixed(2)} (Remaining: ₹${remaining.toFixed(2)})`;
    
    // Card Pin Input Sync
    if (document.getElementById('btn-edit-pin').style.display !== 'none') {
        document.getElementById('parent-pin-input').value = state.minor.pin;
    }
    
    // Transaction log list rendering
    const list = document.getElementById('transaction-history-list');
    const placeholder = document.getElementById('history-empty-placeholder');
    
    // Clear list except for placeholder
    list.innerHTML = "";
    
    if (state.transactions.length === 0) {
        list.appendChild(placeholder);
    } else {
        state.transactions.forEach(tx => {
            const item = document.createElement('div');
            item.className = 'history-item';
            
            const isSuccess = tx.status === "success";
            const statusClass = isSuccess ? 'success' : 'failed';
            const amtPrefix = isSuccess ? '-' : '';
            const statusLabel = isSuccess ? 'Success' : 'Declined';
            
            item.innerHTML = `
                <div class="history-item-left">
                    <span class="history-item-name">${tx.merchantName}</span>
                    <span class="history-item-time">${tx.time} - ${tx.description}</span>
                </div>
                <div class="history-item-right">
                    <span class="history-item-amt ${statusClass}">${amtPrefix}₹${tx.amount.toFixed(2)}</span>
                    <span class="history-item-status ${statusClass}">${statusLabel}</span>
                </div>
            `;
            list.appendChild(item);
        });
    }
}
