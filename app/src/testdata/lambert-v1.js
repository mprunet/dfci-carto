/* Author: 
*/
function Op_impl() {
	this.moins = function(a) {
		return -a;
	}
	this.add = function(a,b) {
		return a+b;
	}
	this.sub = function(a,b) {
		return a-b;
	}
	this.div = function(a,b) {
		return a/b;
	}
	this.mul = function(a,b) {
		return a*b;
	}
	this.sq = function(a) {
		return a*a;
	}
	this.pow = function(a,e) {
		return Math.pow(a,e);
	}
	this.sqrt = function(a) {
		return Math.sqrt(a);
	}
	this.log = function(a) {
		return Math.log(a);
	}
	this.atan = function(a) {
		return Math.atan(a);
	}
	this.tan = function(a) {
		return Math.tan(a);
	}
	this.exp = function(a) {
		return Math.exp(a);
	}
	this.sin = function(a) {
		return Math.sin(a);
	}
	this.cos = function(a) {
		return Math.cos(a);
	}
	this.abs = function(a) {
		return Math.abs(a);
	}
	this.toDegrees = function(rad) {
		return rad * 180 / Math.PI;
	}
	this.toRadian = function(deg) {
		return deg * Math.PI / 180;
	}
}
//Op_impl.prototype = new Math();
var Op = new Op_impl();
function Lambert(_n, _c, _e, _lngCRad, _Xs, _Ys) {
	var C100X = "ABCDEFGHKLMN";
	var C100Y = "BCDEFGHKLMN";
	var N20XY = "02468";
	var C2X = C100X;
	var N2Y = "0123456789";

	var n = _n;
	var e = _e;
	var c = _c;
	var lngCRad = _lngCRad;
	var Xs = _Xs;
	var Ys = _Ys;
	var epsilon = 1.0E-11;
	this.toLngLatRad = function (X, Y) {
		var R = Op.sqrt(Op.add(Op.sq(Op.sub(X, Xs)), Op.sq(Op.sub(Y, Ys))));
		var at = Op.atan(Op.div(Op.sub(X, Xs), Op.sub(Ys, Y)));
		var lambRad = Op.add(lngCRad, Op.div(at, n));
		var L = Op.moins(Op.mul(Op.div(1.0, n), Op.log(Op.div(R, c))));
		return {lat: this.latIso2latRad(L), lng: lambRad};
	};
    this.boundToLngLat = function (bound) {
        return {SO: this.toLngLat(bound.SO.X, bound.SO.Y), NE: this.toLngLat(bound.NE.X, bound.NE.Y),
                SE: this.toLngLat(bound.SE.X, bound.SE.Y), NO: this.toLngLat(bound.NO.X, bound.NO.Y)};        
    };
	this.toLngLat = function (X, Y) {
		var ret = this.toLngLatRad(X, Y);
		ret.lat = Op.toDegrees(ret.lat);
		ret.lng = Op.toDegrees(ret.lng);
		return ret;
	};
	this.rad2XY = function (lngRad, latRad) {
		var latIso = this.latRad2latIso(latRad);
		var X = Op.add(Xs, Op.mul(c, Op.mul(Op.exp(Op.mul(Op.moins(n), latIso)), Op.sin(Op.mul(n, Op.sub(lngRad, lngCRad)))))); 
		var Y = Op.sub(Ys, Op.mul(c, Op.mul(Op.exp(Op.mul(Op.moins(n), latIso)), Op.cos(Op.mul(n, Op.sub(lngRad, lngCRad))))));
		return {X: X, Y: Y};
	};
	this.deg2XY = function (lngDeg, latDeg) {
		return this.rad2XY(Op.toRadian(lngDeg), Op.toRadian(latDeg));
	};
	this.latRad2latIso = function (latRad) {
		var tan = Op.tan(Op.add(Math.PI / 4.0, Op.div(latRad, 2.0)));
		var div = Op.div(Op.sub(1.0, Op.mul(e, Op.sin(latRad))), Op.add(1.0, Op.mul(e, Op.sin(latRad))));
		div = Op.pow(div, Op.div(e, 2.0));
		return Op.log(Op.mul(tan,div));
	};
 	this.latIso2latRad = function (latIso) {
		var phyi = Op.sub(Op.mul(2.0, Op.atan(Op.exp(latIso))), Math.PI / 2.0);
		var phyi_1, arcT, divE2;
		do {
			phyi_1 = phyi;
			divE2 =Op.pow(Op.div(Op.add(1.0, Op.mul(e, Op.sin(phyi_1)))
			                    ,Op.sub(1.0, Op.mul(e, Op.sin(phyi_1))))
		             , Op.div(e, 2.0));
			arcT = Op.atan(Op.mul(divE2, Op.exp(latIso)));
			phyi = Op.sub(Op.mul(2.0, arcT), Math.PI / 2.0);
		} while (Op.abs(Op.sub(phyi, phyi_1)) > epsilon);
		return phyi;
	};
	this.dfci2Lambert = function (dfci) {
		if (dfci.length>=2 && dfci.length <= 8) {
			var Y = 1600000; 
			var X =  C100X.indexOf(dfci.charAt(0)) * 100000;
			Y += C100Y.indexOf(dfci.charAt(1)) * 100000;
			if (dfci.length > 2) X += N20XY.indexOf(dfci.charAt(2)) * 20000;
			if (dfci.length > 3) Y += N20XY.indexOf(dfci.charAt(3)) * 20000;
			if (dfci.length > 4) X += C2X.indexOf(dfci.charAt(4)) * 2000;
			if (dfci.length > 5) Y += N2Y.indexOf(dfci.charAt(5)) * 2000;
			var nextX = 100000;
			var nextY = 100000;
			switch(dfci.length) {
				case 3:
				case 4:
					nextY = 20000;
					nextX = 20000;
					break;
				case 5:
				case 6:
					nextY = 2000;
					nextX = 2000;
					break;
				case 8:
					nextY = 1000;
					nextX = 1000;
					switch (dfci.charAt(7)) {
						case '4' :
							break;
						case '3' :
							X+=1000;
							break;
						case '2' :
							X+=1000;
							Y+=1000;
							break;
						case '1' :
							Y+=1000;
							break;
						case '5' :
							X+=500;
							Y+=500;
							break;
						default:
							nextY = 2000;
							nextX = 2000;
					}
					break;
			}
			return this.polygon(X, Y, nextY);
		} else {
			return null;
		}
		
	};
    this.polygon = function(X, Y, nextX) {
        var nextY = nextX;
        return {SO: {X: X, Y: Y}, NE: {X: X+nextX, Y: Y+nextY}, SE: {X: X+nextX, Y: Y}, NO: {X: X, Y: Y+nextY}};
    };
    this.polygon2LamberDfci =function(poly) {
        var inc = (poly.NE.X - poly.SO.X) / 2;
        return this.lambert2Dfci(poly.SO.X + inc, poly.SO.Y + inc, inc*2);  
    };
    function lCharAt(chaine, index) {
    	if (index < 0 || index >= chaine.length ) {
    		return "       ";
    	} else {
    		return chaine.charAt(index);
    	}
    }
	this.lambert2Dfci = function(x, y, inc) {
        if (typeof inc == 'undefined') {
            inc = 2000;
        }
		y -= 1600000;
		var ret = "";
		ret += lCharAt(C100X, x / 100000);
		x %= 100000;
		ret += lCharAt(C100Y, y / 100000);
		y %= 100000;
        if (inc < 100000) {
            ret += lCharAt(N20XY, x / 20000);
            x %= 20000;
            ret += lCharAt(N20XY, y / 20000);
            y %= 20000;
            if (inc <= 2000) {
                ret += lCharAt(C2X, x / 2000);
                ret += lCharAt(N2Y, y / 2000);
                if (inc == 1000) {
                	x %= 2000;
                	y %= 2000;
                	ret+=".";
                	if (x > 600 && x < 1400 && y > 600 && y < 1400) {
                		ret+="5";
                	} else if (x < 1000 && y < 1000) {
                		ret+="4";
                	} else if (x >= 1000 && y < 1000) {
                		ret+="3";
                	} else if (x >= 1000 && y >= 1000) {
                		ret+="2";
                	} else {
                		ret+="1";
                	}
                }
            } 
        }
        if (ret.length>8) {
        	ret = null;
        }
		return ret;
	};
	this.dfci2Deg = function(dfci) {
		var ret = this.dfci2Lambert(dfci);
		return this.boundToLngLat(ret);
	};
	this.deg2Dfci = function(lng, lat, inc) {
		var ret = this.deg2XY(lng, lat);
		return this.lambert2Dfci(ret.X, ret.Y, inc);
	};

}
var LambertIIe = new Lambert(0.7289686274, 11745793.39, 
				0.08248325676, 0.040792344331977, 600000.0,
				8199695.768);
