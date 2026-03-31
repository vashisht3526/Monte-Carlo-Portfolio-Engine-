/**
 * Binance API Integration Module
 * Handles REST API calls for historical data and WebSocket for real-time prices.
 */

class BinanceAPI {
  constructor() {
    this.baseUrl = 'https://api.binance.com';
    this.wsBaseUrl = 'wss://stream.binance.com:9443/ws';
    this.ws = null;
    this.wsReconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
    this.reconnectDelay = 2000;
    this.listeners = {};
    this.isConnected = false;
    this.currentSymbol = null;
    this.pingInterval = null;
  }

  /**
   * Fetch historical kline (candlestick) data from Binance REST API.
   * @param {string} symbol - Trading pair, e.g., 'BTCUSDT'
   * @param {string} interval - Kline interval: '1m', '5m', '15m', '1h', etc.
   * @param {number} limit - Number of klines to fetch (max 1000)
   * @returns {Promise<Array>} Array of kline objects
   */
  async fetchKlines(symbol, interval = '1m', limit = 500) {
    const url = `${this.baseUrl}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const data = await response.json();

      return data.map(k => ({
        openTime: k[0],
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
        closeTime: k[6],
        quoteVolume: parseFloat(k[7]),
        trades: k[8],
        takerBuyBaseVolume: parseFloat(k[9]),
        takerBuyQuoteVolume: parseFloat(k[10]),
      }));
    } catch (error) {
      console.error('Error fetching klines:', error);
      throw error;
    }
  }

  /**
   * Fetch 24-hour ticker data for a symbol.
   * @param {string} symbol
   * @returns {Promise<Object>}
   */
  async fetch24hTicker(symbol) {
    const url = `${this.baseUrl}/api/v3/ticker/24hr?symbol=${symbol}`;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const data = await response.json();

      return {
        symbol: data.symbol,
        priceChange: parseFloat(data.priceChange),
        priceChangePercent: parseFloat(data.priceChangePercent),
        lastPrice: parseFloat(data.lastPrice),
        highPrice: parseFloat(data.highPrice),
        lowPrice: parseFloat(data.lowPrice),
        volume: parseFloat(data.volume),
        quoteVolume: parseFloat(data.quoteVolume),
      };
    } catch (error) {
      console.error('Error fetching 24h ticker:', error);
      throw error;
    }
  }

  /**
   * Connect to Binance WebSocket for real-time kline data.
   * @param {string} symbol - Trading pair (lowercase)
   * @param {string} interval - Kline interval
   */
  connectWebSocket(symbol, interval = '1m') {
    // Close existing connection
    this.disconnectWebSocket();

    this.currentSymbol = symbol;
    const streamName = `${symbol.toLowerCase()}@kline_${interval}`;
    const wsUrl = `${this.wsBaseUrl}/${streamName}`;

    this.emit('status', { state: 'connecting', message: `Connecting to ${symbol} stream...` });

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        this.isConnected = true;
        this.wsReconnectAttempts = 0;
        this.emit('status', { state: 'connected', message: `Live stream: ${symbol}` });
        this.emit('connected', { symbol });

        // Keep alive with ping
        this.pingInterval = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ method: 'ping' }));
          }
        }, 30000);
      };

      this.ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.e === 'kline') {
            const kline = {
              openTime: data.k.t,
              closeTime: data.k.T,
              symbol: data.k.s,
              interval: data.k.i,
              open: parseFloat(data.k.o),
              high: parseFloat(data.k.h),
              low: parseFloat(data.k.l),
              close: parseFloat(data.k.c),
              volume: parseFloat(data.k.v),
              isClosed: data.k.x,
              quoteVolume: parseFloat(data.k.q),
              trades: data.k.n,
            };

            this.emit('kline', kline);

            if (kline.isClosed) {
              this.emit('klineClosed', kline);
            }
          }
        } catch (e) {
          // Ignore parse errors (pong messages, etc.)
        }
      };

      this.ws.onerror = (error) => {
        console.error('WebSocket error:', error);
        this.emit('status', { state: 'error', message: 'Connection error' });
      };

      this.ws.onclose = (event) => {
        this.isConnected = false;
        clearInterval(this.pingInterval);

        if (this.currentSymbol === symbol) {
          this.emit('status', { state: 'disconnected', message: 'Connection closed' });
          this.attemptReconnect(symbol, interval);
        }
      };
    } catch (error) {
      console.error('Failed to create WebSocket:', error);
      this.emit('status', { state: 'error', message: 'Failed to connect' });
    }
  }

  /**
   * Attempt to reconnect WebSocket with exponential backoff.
   */
  attemptReconnect(symbol, interval) {
    if (this.wsReconnectAttempts >= this.maxReconnectAttempts) {
      this.emit('status', { state: 'error', message: 'Max reconnect attempts reached' });
      return;
    }

    this.wsReconnectAttempts++;
    const delay = this.reconnectDelay * Math.pow(1.5, this.wsReconnectAttempts - 1);

    this.emit('status', {
      state: 'connecting',
      message: `Reconnecting (${this.wsReconnectAttempts}/${this.maxReconnectAttempts})...`
    });

    setTimeout(() => {
      if (this.currentSymbol === symbol) {
        this.connectWebSocket(symbol, interval);
      }
    }, delay);
  }

  /**
   * Disconnect WebSocket.
   */
  disconnectWebSocket() {
    this.currentSymbol = null;
    clearInterval(this.pingInterval);

    if (this.ws) {
      this.ws.onclose = null; // Prevent reconnect
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }

  /**
   * Event emitter methods.
   */
  on(event, callback) {
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event].push(callback);
  }

  off(event, callback) {
    if (this.listeners[event]) {
      this.listeners[event] = this.listeners[event].filter(cb => cb !== callback);
    }
  }

  emit(event, data) {
    if (this.listeners[event]) {
      this.listeners[event].forEach(callback => callback(data));
    }
  }

  /**
   * Format number for display based on price magnitude.
   */
  static formatPrice(price, symbol = 'BTCUSDT') {
    if (price === null || price === undefined || isNaN(price)) return '—';

    if (price >= 1000) {
      return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else if (price >= 1) {
      return price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    } else if (price >= 0.01) {
      return price.toLocaleString('en-US', { minimumFractionDigits: 5, maximumFractionDigits: 5 });
    } else {
      return price.toLocaleString('en-US', { minimumFractionDigits: 8, maximumFractionDigits: 8 });
    }
  }

  /**
   * Format volume for display with suffixes.
   */
  static formatVolume(vol) {
    if (vol >= 1e9) return (vol / 1e9).toFixed(2) + 'B';
    if (vol >= 1e6) return (vol / 1e6).toFixed(2) + 'M';
    if (vol >= 1e3) return (vol / 1e3).toFixed(2) + 'K';
    return vol.toFixed(2);
  }
}

// Export for use in other modules
window.BinanceAPI = BinanceAPI;
